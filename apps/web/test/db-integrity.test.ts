import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { accounts, auditLog, categories, transactionLines, transactions } from '@/server/db/schema';
import { expectDbError, testDb } from './support/db';

let h: DbHandle;
beforeAll(async () => {
  h = await testDb();
});
afterAll(async () => {
  await h?.close();
});

async function account(name: string) {
  const [a] = await h.db.insert(accounts).values({ name, type: 'BANK', currency: 'EUR', reportingClass: 'LIQUIDITY', valuationMode: 'LEDGER' }).returning();
  return a!;
}

describe('database integrity (real PostgreSQL semantics via PGlite)', () => {
  it('applies migrations and seeds system categories', async () => {
    const rows = await h.db.select().from(categories).where(sql`system_key IS NOT NULL`);
    expect(rows.map((r) => r.systemKey)).toContain('TRADING_PNL');
    expect(rows.find((r) => r.systemKey === 'BONUS')!.nature).toBe('BONUS');
  });

  it('accepts a balanced entry and rejects an unbalanced one at commit', async () => {
    const bank = await account('Bank A');
    const [rent] = await h.db.select().from(categories).where(eq(categories.name, 'Loyer'));
    await h.db.transaction(async (tx) => {
      const [t] = await tx.insert(transactions).values({ occurredAt: new Date('2026-11-05T09:00:00Z'), type: 'EXPENSE' }).returning();
      await tx.insert(transactionLines).values([
        { transactionId: t!.id, lineNo: 0, kind: 'CASH', accountId: bank.id, currency: 'EUR', amount: '-805' },
        { transactionId: t!.id, lineNo: 1, kind: 'CATEGORY', categoryId: rent!.id, currency: 'EUR', amount: '805' },
      ]);
    });
    await expect(
      h.db.transaction(async (tx) => {
        const [t] = await tx.insert(transactions).values({ occurredAt: new Date('2026-11-05T09:00:00Z'), type: 'EXPENSE' }).returning();
        await tx.insert(transactionLines).values([
          { transactionId: t!.id, lineNo: 0, kind: 'CASH', accountId: bank.id, currency: 'EUR', amount: '-805' },
          { transactionId: t!.id, lineNo: 1, kind: 'CATEGORY', categoryId: rent!.id, currency: 'EUR', amount: '800' },
        ]);
      }),
    ).rejects.toThrow(/does not balance/);
  });

  it('rejects a multi-currency entry without base amounts', async () => {
    const bank = await account('Bank B');
    const broker = await account('Broker USD');
    await expect(
      h.db.transaction(async (tx) => {
        const [t] = await tx.insert(transactions).values({ occurredAt: new Date(), type: 'TRANSFER' }).returning();
        await tx.insert(transactionLines).values([
          { transactionId: t!.id, lineNo: 0, kind: 'CASH', accountId: bank.id, currency: 'EUR', amount: '-1000' },
          { transactionId: t!.id, lineNo: 1, kind: 'CASH', accountId: broker.id, currency: 'USD', amount: '1085' },
        ]);
      }),
    ).rejects.toThrow(/without a base amount/);
  });

  it('enforces line shape (category XOR account)', async () => {
    const [t] = await h.db.insert(transactions).values({ occurredAt: new Date(), type: 'EXPENSE' }).returning();
    await expect(
      h.db.insert(transactionLines).values({ transactionId: t!.id, lineNo: 0, kind: 'CATEGORY', currency: 'EUR', amount: '5' }),
    ).rejects.toThrow();
  });

  it('keeps numeric precision exactly (no float rounding)', async () => {
    const bank = await account('Precision');
    const [ext] = await h.db.select().from(categories).where(eq(categories.systemKey, 'EXTERNAL'));
    const v = '1234567890123.123456789012345678';
    await h.db.transaction(async (tx) => {
      const [t] = await tx.insert(transactions).values({ occurredAt: new Date(), type: 'DEPOSIT' }).returning();
      await tx.insert(transactionLines).values([
        { transactionId: t!.id, lineNo: 0, kind: 'CASH', accountId: bank.id, currency: 'EUR', amount: v },
        { transactionId: t!.id, lineNo: 1, kind: 'CATEGORY', categoryId: ext!.id, currency: 'EUR', amount: `-${v}` },
      ]);
    });
    const [line] = await h.db.select().from(transactionLines).where(eq(transactionLines.accountId, bank.id));
    expect(line!.amount).toBe(v);
  });

  it('audit log is append-only', async () => {
    await h.db.insert(auditLog).values({ entity: 'test', entityId: '1', action: 'CREATE' });
    await expectDbError(h.db.update(auditLog).set({ action: 'HACK' }), /append-only/);
    await expectDbError(h.db.delete(auditLog), /append-only/);
  });

  it("a used category's nature cannot change", async () => {
    const [rent] = await h.db.select().from(categories).where(eq(categories.name, 'Loyer'));
    await expectDbError(h.db.update(categories).set({ nature: 'INCOME' }).where(eq(categories.id, rent!.id)), /nature cannot change/);
    const [unused] = await h.db.select().from(categories).where(eq(categories.name, 'Cadeaux'));
    await h.db.update(categories).set({ nature: 'INCOME' }).where(eq(categories.id, unused!.id));
  });
});
