import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { accountSnapshots, accounts } from '../db/schema';
import { instant, optionalDecimal, optionalText, parseInput } from '../validation';
import { type ServiceContext, ServiceError, audit, inTransaction, notFound } from './context';

export const snapshotSchema = z.object({
  accountId: z.uuid(),
  at: instant,
  balance: optionalDecimal,
  equity: optionalDecimal,
  credit: optionalDecimal,
  unrealized: optionalDecimal,
  marketValue: optionalDecimal,
  margin: optionalDecimal,
  freeMargin: optionalDecimal,
  withdrawable: optionalDecimal,
  notes: optionalText(),
});

/** Record what a statement / broker platform reports at a moment (used for valuation and reconciliation). */
export async function createSnapshot(ctx: ServiceContext, raw: unknown): Promise<string> {
  const input = parseInput(snapshotSchema, raw);
  const values = [input.balance, input.equity, input.credit, input.unrealized, input.marketValue, input.withdrawable];
  if (values.every((x) => x == null)) throw new ServiceError('EMPTY_SNAPSHOT', 'Enter at least one reported figure');
  return inTransaction(ctx, async (c) => {
    const [account] = await c.db.select().from(accounts).where(eq(accounts.id, input.accountId));
    if (!account) throw notFound('Account');
    const str = (d: typeof input.balance) => (d == null ? null : d.toFixed());
    const [row] = await c.db
      .insert(accountSnapshots)
      .values({
        accountId: input.accountId,
        at: input.at,
        currency: account.currency,
        balance: str(input.balance),
        equity: str(input.equity),
        credit: str(input.credit),
        unrealized: str(input.unrealized),
        marketValue: str(input.marketValue),
        margin: str(input.margin),
        freeMargin: str(input.freeMargin),
        withdrawable: str(input.withdrawable),
        notes: input.notes ?? null,
        createdAt: c.now,
      })
      .returning();
    await audit(c, 'snapshot', row!.id, 'CREATE', null, row);
    return row!.id;
  });
}

export async function deleteSnapshot(ctx: ServiceContext, id: string): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(accountSnapshots).where(eq(accountSnapshots.id, id));
    if (!before || before.deletedAt) throw notFound('Snapshot');
    await c.db.update(accountSnapshots).set({ deletedAt: c.now }).where(eq(accountSnapshots.id, id));
    await audit(c, 'snapshot', id, 'DELETE', before, null);
  });
}

export async function listSnapshots(ctx: ServiceContext, accountId?: string) {
  return ctx.db
    .select()
    .from(accountSnapshots)
    .where(accountId ? and(eq(accountSnapshots.accountId, accountId), isNull(accountSnapshots.deletedAt)) : isNull(accountSnapshots.deletedAt))
    .orderBy(desc(accountSnapshots.at));
}
