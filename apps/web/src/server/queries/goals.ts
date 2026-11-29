import 'server-only';
import { type Dec, type GoalProgress, type Valued, OK, ZERO, addMonthsToKey, computeGoals, dec, localDateOf, mergeQuality, qualityIssue, scopeEffects, sumValued } from '@fcc/engine';
import type { DbOrTx } from '../db/client';
import { listGoals } from '../services/goals';
import { type ValuedDTO, v } from './dto';
import type { PortfolioContext, PortfolioValuation } from './portfolio';

/** Raw goal fields for the edit & funding dialogs. */
export interface GoalFormValues {
  id: string;
  name: string;
  parentId: string | null;
  target: string | null;
  targetDate: string | null;
  priority: number;
  monthlyTarget: string | null;
  manualAmount: string | null;
  notes: string | null;
  status: string;
  hasChildren: boolean;
  allocations: Array<{ accountId: string; mode: string; value: string }>;
}

export interface GoalDTO {
  id: string;
  name: string;
  parentId: string | null;
  notes: string | null;
  priority: number;
  status: string;
  target: string | null;
  targetDate: string | null;
  monthlyTarget: string | null;
  current: ValuedDTO;
  remaining: string | null;
  progress: string | null;
  monthsLeft: number | null;
  requiredMonthly: string | null;
  pace: { monthly: string | null; source: string };
  projectedCompletion: string | null;
  goalStatus: string;
  quality: ValuedDTO['quality'];
  allocations: Array<{ accountId: string; accountName: string; mode: string; value: string; amount: ValuedDTO }>;
  children: GoalDTO[];
}

/**
 * Net contributions per complete month (money moved in or out: transfers, income, employer
 * top-ups, spending — never market moves, interest or broker credit), oldest first. Months before
 * the account's first recorded activity are omitted (unknown, not zero); an account with no
 * recorded flows has no history at all.
 */
export function monthlyContributions(pc: PortfolioContext, accountIds: string[], now: Date, months = 6): { series: Map<string, Dec[]>; missingFx: string[] } {
  const tz = pc.settings.timeZone;
  const base = pc.settings.baseCurrency;
  const current = localDateOf(now, tz).slice(0, 7);
  const keys = Array.from({ length: months }, (_, i) => addMonthsToKey(current, i - months));
  const out = new Map<string, Dec[]>();
  const missingFx: string[] = [];
  for (const id of accountIds) {
    const sums = new Map(keys.map((k) => [k, ZERO]));
    let first: string | null = null;
    let unconvertible = false;
    for (const e of scopeEffects(pc.ledger, new Set([id]), { baseCurrency: base })) {
      const day = localDateOf(e.transaction.occurredAt, tz);
      const k = day.slice(0, 7);
      if (first === null || k < first) first = k;
      if (!sums.has(k)) continue;
      for (const c of e.components) {
        if (c.flowClass !== 'EXTERNAL' || c.bucket === 'OPENING') continue;
        const amt = c.amountBase ?? (c.currency === base ? c.amount : pc.fx.convert(c.amount, c.currency, base, day).value);
        if (amt) sums.set(k, sums.get(k)!.plus(amt));
        else unconvertible = true;
      }
    }
    // A history that cannot be fully converted is not used at all (understating the pace would mislead).
    if (unconvertible) missingFx.push(id);
    out.set(id, first === null || unconvertible ? [] : keys.filter((k) => k >= first!).map((k) => sums.get(k)!));
  }
  return { series: out, missingFx };
}

export async function goalsOverview(db: DbOrTx, pc: PortfolioContext, pv: PortfolioValuation, now: Date) {
  const { goals, allocations } = await listGoals(db);
  const accountValues = new Map(pc.infos.map((a) => [a.id, pv.valuations.get(a.id)!.personalValueBase]));
  const funded = [...new Set(allocations.map((a) => a.accountId))];
  const contributions = monthlyContributions(pc, funded, now);
  const result = computeGoals({
    goals: goals.map((g) => ({
      id: g.id,
      parentId: g.parentId,
      name: g.name,
      targetAmount: g.targetAmount === null ? null : dec(g.targetAmount),
      currency: g.currency,
      targetDate: g.targetDate,
      priority: g.priority,
      monthlyTarget: g.monthlyTarget === null ? null : dec(g.monthlyTarget),
      status: g.status as 'ACTIVE',
      manualAmount: g.manualAmount === null ? null : dec(g.manualAmount),
    })),
    allocations: allocations.map((a) => ({ goalId: a.goalId, accountId: a.accountId, mode: a.mode as 'PERCENT', value: dec(a.value) })),
    accountValues,
    monthlyContributions: contributions.series,
    asOf: localDateOf(now, pc.settings.timeZone),
  });
  const names = new Map(pc.accounts.map((a) => [a.id, a.name]));
  for (const id of contributions.missingFx) {
    result.quality = mergeQuality(result.quality, qualityIssue('PACE_FX_MISSING', 'ESTIMATED', `Contributions to "${names.get(id) ?? id}" could not all be converted (missing exchange rate): that account is left out of the pace.`, { accountId: id }));
  }
  const row = new Map(goals.map((g) => [g.id, g]));
  const toDTO = (p: GoalProgress): GoalDTO => {
    const g = row.get(p.goal.id)!;
    return {
      id: g.id,
      name: g.name,
      parentId: g.parentId,
      notes: g.notes,
      priority: g.priority,
      status: g.status,
      target: p.target?.toFixed() ?? null,
      targetDate: g.targetDate,
      monthlyTarget: g.monthlyTarget,
      current: v(p.current),
      remaining: p.remaining?.toFixed() ?? null,
      progress: p.progress?.toFixed() ?? null,
      monthsLeft: p.monthsLeft,
      requiredMonthly: p.requiredMonthly?.toFixed() ?? null,
      pace: { monthly: p.pace.monthly?.toFixed() ?? null, source: p.pace.source },
      projectedCompletion: p.projectedCompletion,
      goalStatus: p.status,
      quality: p.quality,
      allocations: p.allocations.map((a) => ({ accountId: a.accountId, accountName: names.get(a.accountId) ?? '?', mode: a.mode, value: a.value.toFixed(), amount: v(a.amount) })),
      children: p.children.map(toDTO),
    };
  };
  const live = new Set(goals.filter((g) => g.status !== 'ARCHIVED').map((g) => g.id));
  const hasChildren = new Set(goals.map((g) => g.parentId).filter((x): x is string => x !== null));
  const forms: Record<string, GoalFormValues> = {};
  const usedElsewhere: Record<string, Record<string, string>> = {};
  for (const g of goals) {
    forms[g.id] = {
      id: g.id,
      name: g.name,
      parentId: g.parentId,
      target: g.targetAmount,
      targetDate: g.targetDate,
      priority: g.priority,
      monthlyTarget: g.monthlyTarget,
      manualAmount: g.manualAmount,
      notes: g.notes,
      status: g.status,
      hasChildren: hasChildren.has(g.id),
      allocations: allocations.filter((a) => a.goalId === g.id).map((a) => ({ accountId: a.accountId, mode: a.mode, value: a.value })),
    };
    const used = new Map<string, Dec>();
    for (const a of allocations) {
      if (a.goalId === g.id || a.mode !== 'PERCENT' || !live.has(a.goalId)) continue;
      used.set(a.accountId, (used.get(a.accountId) ?? ZERO).plus(a.value));
    }
    usedElsewhere[g.id] = Object.fromEntries([...used].map(([k, x]) => [k, x.toFixed()]));
  }
  const openAccounts = pc.accounts.filter((a) => !a.archivedAt && a.type !== 'LIABILITY');
  const unallocated = [...result.unallocated.entries()].filter(([id, val]) => openAccounts.some((a) => a.id === id) && (val.value === null || val.value.greaterThan(0)));

  // Totals over active top-level goals (sub-goals are already inside their parent). Partial sums are flagged.
  const activeRoots = result.goals.filter((p) => p.goal.status !== 'ACHIEVED');
  // A goal with its own target and deadline counts as a whole; otherwise its sub-goals count.
  const deadlineGoals = (p: GoalProgress): GoalProgress[] => (p.target !== null && p.goal.targetDate ? [p] : p.children.filter((c) => c.goal.status !== 'ACHIEVED').flatMap(deadlineGoals));
  const withDeadline = activeRoots.flatMap(deadlineGoals).filter((p) => p.status !== 'OVERDUE' && p.status !== 'ACHIEVED');
  const orMissing = (x: Dec | null, p: GoalProgress): Valued<Dec> => (x === null ? { value: null, quality: { ...p.current.quality, status: 'MISSING' } } : { value: x, quality: OK });
  const totals = {
    earmarked: v(sumValued(activeRoots.map((p) => p.current), 'Earmarked total')),
    toSave: v(sumValued(activeRoots.filter((p) => p.target !== null).map((p) => orMissing(p.remaining, p)), 'Still to save')),
    needed: v(sumValued(withDeadline.map((p) => orMissing(p.requiredMonthly, p)), 'Needed per month')),
    neededCount: withDeadline.length,
    free: v(sumValued(unallocated.map(([, val]) => val), 'Not earmarked')),
  };
  return {
    totals,
    goals: result.goals.map(toDTO),
    /** Positive value of open accounts that no goal has earmarked. */
    unallocated: unallocated.map(([id, val]) => ({ accountId: id, name: names.get(id) ?? '?', value: v(val) })),
    quality: result.quality,
    forms,
    usedElsewhere,
    parents: goals.filter((g) => g.parentId === null && g.status !== 'ARCHIVED').map((g) => ({ id: g.id, name: g.name })),
    archived: goals.filter((g) => g.status === 'ARCHIVED').map((g) => ({ id: g.id, name: g.name, target: g.targetAmount, targetDate: g.targetDate })),
    fundingAccounts: openAccounts.map((a) => ({ id: a.id, name: a.name, value: accountValues.get(a.id)?.value?.toFixed() ?? null })),
  };
}
