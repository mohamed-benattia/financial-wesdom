import { type Dec, ZERO, dec } from '@fcc/engine';
import { eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../db/client';
import { accounts, goalAllocations, goals } from '../db/schema';
import { localDate, nonNegativeDecimal, optionalDecimal, optionalText, parseInput } from '../validation';
import { type ServiceContext, ServiceError, audit, inTransaction, notFound } from './context';

const goalSchema = z.object({
  name: z.string().trim().min(1).max(80),
  parentId: z.uuid().nullable().optional(),
  targetAmount: optionalDecimal,
  targetDate: localDate.nullable().optional().or(z.literal('').transform(() => null)),
  priority: z.number().int().min(1).max(5).default(3),
  monthlyTarget: optionalDecimal,
  /** Money held outside tracked accounts. Shown as unverified (ESTIMATED), never mixed silently. */
  manualAmount: optionalDecimal,
  notes: optionalText(),
  status: z.enum(['ACTIVE', 'ACHIEVED', 'ARCHIVED']).optional(),
});

const s = (d: { toFixed: () => string } | null | undefined) => (d == null ? null : d.toFixed());

const allocationSchema = z.array(
  z.object({
    accountId: z.uuid(),
    mode: z.enum(['PERCENT', 'AMOUNT']),
    value: nonNegativeDecimal,
  }),
);
type AllocationInput = z.infer<typeof allocationSchema>[number];

/**
 * An account can never be allocated beyond 100 % in total across live goals — the same euro
 * cannot fund two goals. Checked in decimal arithmetic, at write time.
 */
async function assertCapacity(c: ServiceContext, goalId: string, list: Array<Pick<AllocationInput, 'accountId' | 'mode'> & { value: Dec }>): Promise<void> {
  const pct = list.filter((a) => a.mode === 'PERCENT');
  if (!pct.length) return;
  const others = await c.db
    .select({ accountId: goalAllocations.accountId, mode: goalAllocations.mode, value: goalAllocations.value, status: goals.status })
    .from(goalAllocations)
    .innerJoin(goals, eq(goals.id, goalAllocations.goalId))
    .where(ne(goalAllocations.goalId, goalId));
  const names = new Map((await c.db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(inArray(accounts.id, pct.map((a) => a.accountId)))).map((a) => [a.id, a.name]));
  for (const a of pct) {
    if (a.value.greaterThan(100)) throw new ServiceError('VALIDATION', 'A percentage cannot exceed 100');
    const used = others.filter((o) => o.accountId === a.accountId && o.mode === 'PERCENT' && o.status !== 'ARCHIVED').reduce((t, o) => t.plus(o.value), ZERO);
    if (used.plus(a.value).greaterThan(100)) {
      throw new ServiceError('OVER_ALLOCATED', `"${names.get(a.accountId) ?? 'This account'}" is already ${used.toFixed()} % allocated to other goals — at most ${dec(100).minus(used).toFixed()} % is left.`);
    }
  }
}

export async function saveGoal(ctx: ServiceContext, id: string | null, raw: unknown): Promise<string> {
  const input = parseInput(goalSchema, raw);
  return inTransaction(ctx, async (c) => {
    if (input.parentId) {
      if (input.parentId === id) throw new ServiceError('CYCLE', 'A goal cannot be its own parent');
      const [parent] = await c.db.select().from(goals).where(eq(goals.id, input.parentId));
      if (!parent) throw notFound('Parent goal');
      if (parent.parentId) throw new ServiceError('DEPTH', 'Goals can be nested one level only');
      if (id && (await c.db.select({ id: goals.id }).from(goals).where(eq(goals.parentId, id))).length) {
        throw new ServiceError('DEPTH', 'This goal has sub-goals, so it cannot become a sub-goal itself');
      }
    }
    const values = {
      name: input.name,
      parentId: input.parentId ?? null,
      targetAmount: s(input.targetAmount),
      targetDate: input.targetDate ?? null,
      priority: input.priority,
      monthlyTarget: s(input.monthlyTarget),
      manualAmount: s(input.manualAmount),
      notes: input.notes ?? null,
      ...(input.status ? { status: input.status } : {}),
      updatedAt: c.now,
    };
    if (id) {
      const [before] = await c.db.select().from(goals).where(eq(goals.id, id));
      if (!before) throw notFound('Goal');
      if (before.status === 'ARCHIVED' && input.status && input.status !== 'ARCHIVED') {
        // Reactivating brings the goal's funding back: it must still fit.
        const own = await c.db.select().from(goalAllocations).where(eq(goalAllocations.goalId, id));
        await assertCapacity(c, id, own.map((a) => ({ accountId: a.accountId, mode: a.mode as 'PERCENT', value: dec(a.value) })));
      }
      await c.db.update(goals).set(values).where(eq(goals.id, id));
      await audit(c, 'goal', id, 'UPDATE', before, values);
      return id;
    }
    const [row] = await c.db.insert(goals).values({ ...values, createdAt: c.now }).returning();
    await audit(c, 'goal', row!.id, 'CREATE', null, row);
    return row!.id;
  });
}

export async function setGoalStatus(ctx: ServiceContext, id: string, status: 'ACTIVE' | 'ACHIEVED' | 'ARCHIVED'): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(goals).where(eq(goals.id, id));
    if (!before) throw notFound('Goal');
    if (before.status === 'ARCHIVED' && status !== 'ARCHIVED') {
      const own = await c.db.select().from(goalAllocations).where(eq(goalAllocations.goalId, id));
      await assertCapacity(c, id, own.map((a) => ({ accountId: a.accountId, mode: a.mode as 'PERCENT', value: dec(a.value) })));
    }
    await c.db.update(goals).set({ status, updatedAt: c.now }).where(eq(goals.id, id));
    await audit(c, 'goal', id, status === 'ARCHIVED' ? 'ARCHIVE' : before.status === 'ARCHIVED' ? 'RESTORE' : 'UPDATE', { status: before.status }, { status });
  });
}

/** Delete a goal and its funding links. Sub-goals are kept and become top-level goals. */
export async function deleteGoal(ctx: ServiceContext, id: string): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(goals).where(eq(goals.id, id));
    if (!before) throw notFound('Goal');
    await c.db.update(goals).set({ parentId: null, updatedAt: c.now }).where(eq(goals.parentId, id));
    await c.db.delete(goals).where(eq(goals.id, id)); // allocations cascade
    await audit(c, 'goal', id, 'DELETE', before, null);
  });
}

/** Replace a goal's funding (see assertCapacity). */
export async function setAllocations(ctx: ServiceContext, goalId: string, raw: unknown): Promise<void> {
  const list = parseInput(allocationSchema, raw);
  await inTransaction(ctx, async (c) => {
    const [goal] = await c.db.select().from(goals).where(eq(goals.id, goalId));
    if (!goal) throw notFound('Goal');
    const ids = [...new Set(list.map((a) => a.accountId))];
    if (ids.length !== list.length) throw new ServiceError('DUPLICATE', 'Each account can appear once per goal');
    if (ids.length) {
      const accs = await c.db.select({ id: accounts.id }).from(accounts).where(inArray(accounts.id, ids));
      if (accs.length !== ids.length) throw notFound('Account');
      if (goal.status !== 'ARCHIVED') await assertCapacity(c, goalId, list);
    }
    const before = await c.db.select().from(goalAllocations).where(eq(goalAllocations.goalId, goalId));
    await c.db.delete(goalAllocations).where(eq(goalAllocations.goalId, goalId));
    if (list.length) await c.db.insert(goalAllocations).values(list.map((a) => ({ goalId, accountId: a.accountId, mode: a.mode, value: a.value.toFixed() })));
    await audit(c, 'goal', goalId, 'UPDATE', { allocations: before }, { allocations: list.map((a) => ({ ...a, value: a.value.toFixed() })) });
  });
}

const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Goals by priority, then name in natural (accent-aware) order: "Épargne" sorts with E, not after Z. */
export async function listGoals(db: DbOrTx) {
  const [g, a] = await Promise.all([db.select().from(goals), db.select().from(goalAllocations)]);
  g.sort((x, y) => x.priority - y.priority || byName.compare(x.name, y.name));
  return { goals: g, allocations: a };
}
