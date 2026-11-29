import { dec } from '@fcc/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { type GoalDTO, goalsOverview } from '@/server/queries/goals';
import { loadPortfolio, valuePortfolio } from '@/server/queries/portfolio';
import { createAccount } from '@/server/services/accounts';
import type { ServiceContext } from '@/server/services/context';
import { deleteGoal, saveGoal, setAllocations, setGoalStatus } from '@/server/services/goals';
import { recordOperation } from '@/server/services/ledger';
import { createSnapshot } from '@/server/services/snapshots';
import { testDb } from './support/db';

let h: DbHandle;
let ctx: ServiceContext;

beforeAll(async () => {
  h = await testDb();
  ctx = { db: h.db, userId: null, now: new Date('2026-11-14T12:00:00Z') };
});
afterAll(async () => {
  await h?.close();
});

const load = async () => {
  const pc = await loadPortfolio(h.db);
  return goalsOverview(h.db, pc, valuePortfolio(pc, ctx.now), ctx.now);
};
const flat = (goals: GoalDTO[]): GoalDTO[] => goals.flatMap((g) => [g, ...flat(g.children)]);
const round2 = (x: string | null) => (x === null ? null : dec(x).toDecimalPlaces(2).toFixed());

describe('goals', () => {
  let bank: string;
  let livret: string;
  let ldds: string;
  let peg: string;
  let wedding: string;
  let reception: string;
  let rings: string;
  let buffer: string;

  it('derives progress from account allocations, sub-goals and real contributions — no double counting', async () => {
    bank = (await createAccount(ctx, { name: 'Compte courant', type: 'BANK', currency: 'EUR', opening: { amount: '10000', at: '2026-01-01T00:00:00Z' } })).id;
    livret = (await createAccount(ctx, { name: 'Livret A', type: 'CASH_SAVINGS', currency: 'EUR', opening: { amount: '3000', at: '2026-01-01T00:00:00Z' } })).id;
    ldds = (await createAccount(ctx, { name: 'LDDS', type: 'CASH_SAVINGS', currency: 'EUR' })).id;
    peg = (await createAccount(ctx, { name: 'PEG', type: 'EMPLOYEE_SAVINGS', currency: 'EUR' })).id;
    for (const m of ['06', '07', '08', '09', '10']) await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: livret, amount: '500', occurredAt: `2026-${m}-05T09:00:00Z` });
    await createSnapshot(ctx, { accountId: peg, at: '2026-11-01T09:00:00Z', marketValue: '8000' });

    wedding = await saveGoal(ctx, null, { name: 'Projet mariage', priority: 1 });
    reception = await saveGoal(ctx, null, { name: 'Réception', parentId: wedding, targetAmount: '12000', targetDate: '2027-06-30', priority: 1 });
    rings = await saveGoal(ctx, null, { name: 'Bagues', parentId: wedding, targetAmount: '3 000', targetDate: '2027-03-31', priority: 1 });
    buffer = await saveGoal(ctx, null, { name: 'Épargne de précaution', targetAmount: '10000', priority: 2 });
    await setAllocations(ctx, reception, [
      { accountId: livret, mode: 'PERCENT', value: '100' },
      { accountId: ldds, mode: 'PERCENT', value: '100' },
    ]);
    await setAllocations(ctx, rings, [{ accountId: peg, mode: 'AMOUNT', value: '2000' }]);
    await setAllocations(ctx, buffer, [{ accountId: peg, mode: 'PERCENT', value: '50' }]);

    const o = await load();
    const all = flat(o.goals);
    const w = all.find((g) => g.name === 'Projet mariage')!;
    const r = all.find((g) => g.name === 'Réception')!;
    const b = all.find((g) => g.name === 'Bagues')!;
    const p = all.find((g) => g.name === 'Épargne de précaution')!;

    // Parent without its own target: sum of the sub-goals' targets; current = sub-goals' money.
    expect(w.target).toBe('15000');
    expect(w.current.value).toBe('7500');
    expect(w.children.map((c) => c.name).sort()).toEqual(['Bagues', 'Réception']);

    // Livret A = opening 3000 + 5 × 500. The opening balance is not a "contribution";
    // the account existed all along, so May's 0 is a real month: pace = 2500 / 6.
    expect(r.current.value).toBe('5500');
    expect(r.remaining).toBe('6500');
    expect(r.monthsLeft).toBe(7);
    expect(round2(r.pace.monthly)).toBe('416.67');
    expect(r.pace.source).toBe('HISTORY');
    expect(r.projectedCompletion).toBe('2028-03-14'); // ceil(6500 / 416.67) = 16 months
    expect(r.goalStatus).toBe('BEHIND');
    expect(round2(r.requiredMonthly)).toBe('928.57');

    // PEG 8000: the fixed 2000 is served first, then 50 % of the remaining 6000.
    expect(b.current.value).toBe('2000');
    expect(p.current.value).toBe('3000');
    expect(b.goalStatus).toBe('NO_PROGRESS'); // a statement value tells nothing about contributions
    expect(p.goalStatus).toBe('NO_PROGRESS');

    // Each euro is counted once: earmarked + not earmarked = total of the accounts.
    expect(o.totals.earmarked.value).toBe('10500');
    expect(Object.fromEntries(o.unallocated.map((u) => [u.name, u.value.value]))).toEqual({ 'Compte courant': '7500', PEG: '3000' });
    expect(dec(o.totals.earmarked.value!).plus(o.totals.free.value!).toFixed()).toBe('21000'); // 7500 + 5500 + 8000
    expect(o.totals.toSave.value).toBe('14500'); // wedding 15000 − 7500 + buffer 10000 − 3000
    // The wedding has no deadline of its own, so its sub-goals' deadlines count: 6500/7 + 1000/4.
    expect(o.totals.neededCount).toBe(2);
    expect(round2(o.totals.needed.value)).toBe('1178.57');
  });

  it('moving money between two accounts funding the same goal changes nothing', async () => {
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: livret, toAccountId: ldds, amount: '1000', occurredAt: '2026-11-02T09:00:00Z' });
    const r = flat((await load()).goals).find((g) => g.name === 'Réception')!;
    expect(r.current.value).toBe('5500');
    expect(r.allocations.map((a) => [a.accountName, a.amount.value])).toEqual([
      ['Livret A', '4500'],
      ['LDDS', '1000'],
    ]);
    expect(round2(r.pace.monthly)).toBe('416.67');
  });

  it('never earmarks an account beyond 100 % across goals', async () => {
    const trip = await saveGoal(ctx, null, { name: 'Voyage', targetAmount: '2000' });
    await expect(setAllocations(ctx, trip, [{ accountId: peg, mode: 'PERCENT', value: '50.5' }])).rejects.toThrow(/"PEG" is already 50 % allocated to other goals — at most 50 % is left/);
    await setAllocations(ctx, trip, [{ accountId: peg, mode: 'PERCENT', value: '50' }]); // exactly 100 % is fine
    await expect(setAllocations(ctx, buffer, [{ accountId: peg, mode: 'PERCENT', value: '60' }])).rejects.toThrow(/already 50 %/);
    await expect(setAllocations(ctx, trip, [{ accountId: peg, mode: 'PERCENT', value: '101' }])).rejects.toThrow(/cannot exceed 100/);
    await expect(setAllocations(ctx, trip, [{ accountId: bank, mode: 'PERCENT', value: '10' }, { accountId: bank, mode: 'AMOUNT', value: '10' }])).rejects.toThrow(/once per goal/);

    // Archiving releases the funding…
    await setGoalStatus(ctx, trip, 'ARCHIVED');
    await setAllocations(ctx, buffer, [{ accountId: peg, mode: 'PERCENT', value: '100' }]);
    expect(flat((await load()).goals).find((g) => g.name === 'Épargne de précaution')!.current.value).toBe('6000');
    // …and restoring is refused while it would double count.
    await expect(setGoalStatus(ctx, trip, 'ACTIVE')).rejects.toThrow(/already 100 % allocated — at most 0 % is left|already 100 % allocated to other goals — at most 0 % is left/);
    const o = await load();
    expect(o.archived.map((g) => g.name)).toEqual(['Voyage']);
    expect(o.quality.issues.filter((i) => i.code === 'ALLOCATION_OVER_100')).toEqual([]);
  });

  it('keeps nesting to one level and detaches sub-goals when a parent is deleted', async () => {
    await expect(saveGoal(ctx, null, { name: 'Fleurs', parentId: reception })).rejects.toThrow(/one level/);
    await expect(saveGoal(ctx, wedding, { name: 'Projet mariage', parentId: buffer })).rejects.toThrow(/has sub-goals/);
    await expect(saveGoal(ctx, null, { name: 'Sans cible', targetAmount: '' })).resolves.toBeTypeOf('string');
    const noTarget = flat((await load()).goals).find((g) => g.name === 'Sans cible')!;
    expect(noTarget.target).toBeNull(); // empty means "not decided", never 0
    expect(noTarget.goalStatus).toBe('NO_TARGET');

    await deleteGoal(ctx, wedding);
    const o = await load();
    expect(o.goals.map((g) => g.name)).toEqual(expect.arrayContaining(['Réception', 'Bagues']));
    expect(o.goals.find((g) => g.name === 'Réception')!.parentId).toBeNull();
  });
});
