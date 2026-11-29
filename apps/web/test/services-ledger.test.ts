import { FxTable, balancesOf, dec, tradingCapital } from '@fcc/engine';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { auditLog, categories } from '@/server/db/schema';
import { loadLedger } from '@/server/ledger/repository';
import { archiveAccount, createAccount, updateAccount } from '@/server/services/accounts';
import type { ServiceContext } from '@/server/services/context';
import { deleteOperation, operationFromTransaction, recordOperation, restoreOperation, updateOperation } from '@/server/services/ledger';
import { testDb } from './support/db';

let h: DbHandle;
let ctx: ServiceContext;
const ids: Record<string, string> = {};

beforeAll(async () => {
  h = await testDb();
  ctx = { db: h.db, userId: null, now: new Date('2026-11-14T12:00:00Z') };
  ids.bank = (await createAccount(ctx, { name: 'Boursorama', type: 'BANK', currency: 'EUR', opening: { amount: '3000', at: '2026-01-01T00:00:00Z' } })).id;
  ids.broker = (await createAccount(ctx, { name: 'CFD Day trading', institutionName: 'Broker X', type: 'CFD_BROKER', currency: 'EUR' })).id;
  ids.usd = (await createAccount(ctx, { name: 'CFD USD', institutionName: 'Broker X', type: 'CFD_BROKER', currency: 'USD' })).id;
  const [rent] = await h.db.select().from(categories).where(eq(categories.name, 'Loyer'));
  const [salary] = await h.db.select().from(categories).where(eq(categories.name, 'Salaire'));
  ids.rent = rent!.id;
  ids.salary = salary!.id;
});
afterAll(async () => {
  await h?.close();
});

describe("services → database → engine: the user's reference example", () => {
  it('records deposits, trades and a withdrawal, then reconciles 850 / 700 / +150', async () => {
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: ids.bank!, toAccountId: ids.broker!, amount: '500', occurredAt: '2026-01-05T09:00:00Z' });
    await recordOperation(ctx, { kind: 'ADJUSTMENT', accountId: ids.broker!, amount: '-120', adjustmentClass: 'PERFORMANCE', occurredAt: '2026-01-10T09:00:00Z', description: 'Trading result (summary)' });
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: ids.bank!, toAccountId: ids.broker!, amount: '300', occurredAt: '2026-02-01T09:00:00Z' });
    await recordOperation(ctx, { kind: 'BONUS_CREDIT', accountId: ids.broker!, amount: '150', occurredAt: '2026-02-01T10:00:00Z' });
    await recordOperation(ctx, { kind: 'ADJUSTMENT', accountId: ids.broker!, amount: '270', adjustmentClass: 'PERFORMANCE', occurredAt: '2026-02-15T09:00:00Z' });
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: ids.broker!, toAccountId: ids.bank!, amount: '100', occurredAt: '2026-03-01T09:00:00Z' });

    const ledger = await loadLedger(h.db, { accountIds: [ids.broker!] });
    expect(ledger.map((t) => t.type)).toEqual(['DEPOSIT', 'ADJUSTMENT', 'DEPOSIT', 'BONUS_CREDIT', 'ADJUSTMENT', 'WITHDRAWAL']);
    const s = tradingCapital({
      accountIds: [ids.broker!],
      transactions: ledger,
      snapshots: [],
      currency: 'EUR',
      baseCurrency: 'EUR',
      fx: new FxTable(),
      timeZone: 'Europe/Paris',
      asOf: new Date('2026-03-31T00:00:00Z'),
      openPositionsAt: () => false,
    });
    expect(s.deposits.toFixed()).toBe('800');
    expect(s.withdrawals.toFixed()).toBe('100');
    expect(s.netExternalCapital.toFixed()).toBe('700');
    expect(s.balance.toFixed()).toBe('850');
    expect(s.netTradingPerformance.value!.toFixed()).toBe('150');
    expect(s.bonus.current.toFixed()).toBe('150');
    expect(s.equity.value!.toFixed()).toBe('1000');
    expect(s.personalEquity.value!.toFixed()).toBe('850');
  });

  it('net worth is unchanged by internal transfers (bank + broker)', async () => {
    const ledger = await loadLedger(h.db);
    const bank = balancesOf(ledger, ids.bank!);
    const broker = balancesOf(ledger, ids.broker!);
    // 3000 opening − 500 − 300 + 100 = 2300 ; broker 850 → total 3150 = 3000 + 150 trading
    expect(bank.cash.get('EUR').toFixed()).toBe('2300');
    expect(bank.cash.get('EUR').plus(broker.cash.get('EUR')).toFixed()).toBe('3150');
  });
});

describe('ledger operations', () => {
  it('cross-currency transfer requires the received amount and stores the executed rate', async () => {
    await expect(recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: ids.bank!, toAccountId: ids.usd!, amount: '1000', occurredAt: '2026-05-01T09:00:00Z' })).rejects.toThrow(/amount received/);
    const id = await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: ids.bank!, toAccountId: ids.usd!, amount: '1000', toAmount: '1085,50', occurredAt: '2026-05-01T09:00:00Z' });
    const [t] = await loadLedger(h.db, { ids: [id] });
    const usdLine = t!.lines.find((l) => l.accountId === ids.usd)!;
    expect(usdLine.amount.toFixed()).toBe('1085.5');
    expect(usdLine.amountBase!.toFixed()).toBe('1000');
    expect(t!.type).toBe('DEPOSIT');
  });

  it('rejects a category of the wrong nature', async () => {
    await expect(recordOperation(ctx, { kind: 'EXPENSE', accountId: ids.bank!, categoryId: ids.salary!, amount: '10', occurredAt: '2026-11-01T09:00:00Z' })).rejects.toThrow(/income category/);
  });

  it('parses French-formatted amounts exactly', async () => {
    const id = await recordOperation(ctx, { kind: 'EXPENSE', accountId: ids.bank!, categoryId: ids.rent!, amount: '1 234,56', occurredAt: '2026-11-05T09:00:00Z' });
    const [t] = await loadLedger(h.db, { ids: [id] });
    expect(t!.lines[0]!.amount.toFixed()).toBe('-1234.56');
  });

  it('edits with optimistic locking, soft-deletes and restores — all audited', async () => {
    const id = await recordOperation(ctx, { kind: 'EXPENSE', accountId: ids.bank!, categoryId: ids.rent!, amount: '805', occurredAt: '2026-11-05T09:00:00Z', description: 'Loyer novembre' });
    const [t] = await loadLedger(h.db, { ids: [id] });
    const form = operationFromTransaction(t!)!;
    expect(form).toMatchObject({ kind: 'EXPENSE', amount: '805', categoryId: ids.rent });

    await updateOperation(ctx, id, { ...form, amount: '810' } as never, 1);
    await expect(updateOperation(ctx, id, { ...form, amount: '820' } as never, 1)).rejects.toThrow(/modified elsewhere/);
    const [edited] = await loadLedger(h.db, { ids: [id] });
    expect(edited!.version).toBe(2);
    expect(edited!.lines[0]!.amount.toFixed()).toBe('-810');

    await deleteOperation(ctx, id);
    expect(await loadLedger(h.db, { ids: [id] })).toHaveLength(0);
    await restoreOperation(ctx, id);
    expect(await loadLedger(h.db, { ids: [id] })).toHaveLength(1);

    const trail = await h.db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(trail.map((a) => a.action)).toEqual(['CREATE', 'UPDATE', 'DELETE', 'RESTORE']);
    expect((trail[1]!.before as { lines: Array<{ amount: string }> }).lines[0]!.amount).toBe('-805');
  });

  it('archived accounts cannot receive new operations; currency is locked once used', async () => {
    const temp = await createAccount(ctx, { name: 'Old wallet', type: 'CASH', currency: 'EUR' });
    await archiveAccount(ctx, temp.id);
    await expect(recordOperation(ctx, { kind: 'EXTERNAL_IN', accountId: temp.id, amount: '5', occurredAt: '2026-11-01T09:00:00Z' })).rejects.toThrow(/archived/);
    await expect(updateAccount(ctx, ids.bank!, { currency: 'USD' })).rejects.toThrow(/cannot change/);
  });

  it('opening balances are flows, never income', async () => {
    const ledger = await loadLedger(h.db, { accountIds: [ids.bank!] });
    const opening = ledger.find((t) => t.type === 'OPENING_BALANCE')!;
    expect(opening.lines.find((l) => l.kind === 'CATEGORY')!.nature).toBe('OPENING');
    expect(dec(opening.lines[0]!.amount).toFixed()).toBe('3000');
  });
});
