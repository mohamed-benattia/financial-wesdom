import { type Dec, ZERO, dec, minDec } from '../core/decimal';
import { type LocalDate, addMonthsClamped, calendarMonthsBetween } from '../core/dates';
import { type Quality, type Valued, OK, mergeQuality, qualityIssue } from '../core/quality';

export interface GoalInput {
  id: string;
  parentId: string | null;
  name: string;
  /** null = not set yet (e.g. workbook "Apport immobilier" target 0). */
  targetAmount: Dec | null;
  currency: string;
  targetDate: LocalDate | null;
  /** 1 = highest. Fixed-amount allocations are served in priority order. */
  priority: number;
  monthlyTarget: Dec | null;
  status: 'ACTIVE' | 'ACHIEVED' | 'ARCHIVED';
  /** Amount held outside tracked accounts (flagged: cannot be verified, may double count). */
  manualAmount?: Dec | null;
}

/** Share of an account's value earmarked for a goal. */
export interface GoalAllocation {
  goalId: string;
  accountId: string;
  mode: 'PERCENT' | 'AMOUNT';
  /** PERCENT: 0–100. AMOUNT: money in the base currency. */
  value: Dec;
}

export interface GoalsInput {
  goals: GoalInput[];
  allocations: GoalAllocation[];
  /** Current personal value of each account (base currency). */
  accountValues: Map<string, Valued<Dec>>;
  /** Net contributions (flows, not market moves) per complete month, oldest → newest, base currency. */
  monthlyContributions: Map<string, Dec[]>;
  asOf: LocalDate;
  /** Months of history used to measure the pace. Default 6. */
  paceMonths?: number;
}

export type GoalStatus = 'ACHIEVED' | 'ON_TRACK' | 'BEHIND' | 'OVERDUE' | 'NO_TARGET' | 'NO_DEADLINE' | 'NO_PROGRESS' | 'UNKNOWN';

export interface GoalProgress {
  goal: GoalInput;
  current: Valued<Dec>;
  target: Dec | null;
  remaining: Dec | null;
  progress: Dec | null;
  monthsLeft: number | null;
  /** remaining ÷ months left (whole remaining when due this month or overdue). */
  requiredMonthly: Dec | null;
  pace: { monthly: Dec | null; source: 'HISTORY' | 'PLANNED' | 'NONE' };
  projectedCompletion: LocalDate | null;
  onTrack: boolean | null;
  status: GoalStatus;
  allocations: Array<{ accountId: string; mode: GoalAllocation['mode']; value: Dec; amount: Valued<Dec> }>;
  children: GoalProgress[];
  quality: Quality;
}

export interface GoalsResult {
  goals: GoalProgress[];
  /** Value of each account not earmarked for any goal. */
  unallocated: Map<string, Valued<Dec>>;
  quality: Quality;
}

/**
 * Goal progress from allocations of real account values. Because a goal only owns a
 * share of accounts (Σ shares per account ≤ 100 %), the same euro can never count for
 * two goals, and moving money between two accounts funding the same goal changes nothing.
 */
export function computeGoals(input: GoalsInput): GoalsResult {
  let quality: Quality = OK;
  const goalById = new Map(input.goals.map((g) => [g.id, g]));
  const allocAmounts = new Map<GoalAllocation, Valued<Dec>>();
  const unallocated = new Map<string, Valued<Dec>>();
  /** Scale applied to percentages when an account is allocated beyond 100 %. */
  const pctScaleByAccount = new Map<string, Dec>();
  const isLive = (goalId: string) => {
    const g = goalById.get(goalId);
    return !!g && g.status !== 'ARCHIVED';
  };

  // ---- resolve allocations per account ------------------------------------------------------
  const byAccount = new Map<string, GoalAllocation[]>();
  for (const a of input.allocations) {
    // Archived goals release their share of the account.
    if (!isLive(a.goalId)) continue;
    const list = byAccount.get(a.accountId) ?? [];
    list.push(a);
    byAccount.set(a.accountId, list);
  }
  for (const [accountId, value] of input.accountValues) if (!byAccount.has(accountId)) unallocated.set(accountId, value);

  for (const [accountId, list] of byAccount) {
    const v = input.accountValues.get(accountId) ?? { value: null, quality: qualityIssue('ACCOUNT_VALUE_MISSING', 'MISSING', `No value for account ${accountId}`) };
    if (v.value === null) {
      for (const a of list) allocAmounts.set(a, { value: null, quality: v.quality });
      continue;
    }
    const available = v.value.greaterThan(0) ? v.value : ZERO;
    const pctTotal = list.filter((a) => a.mode === 'PERCENT').reduce((s, a) => s.plus(a.value), ZERO);
    if (pctTotal.greaterThan(100)) {
      quality = mergeQuality(quality, qualityIssue('ALLOCATION_OVER_100', 'ESTIMATED', `Account ${accountId}: goal percentages add up to ${pctTotal.toFixed()} % (> 100 %); scaled down.`, { accountId }));
    }
    const pctScale = pctTotal.greaterThan(100) ? dec(100).div(pctTotal) : dec(1);
    pctScaleByAccount.set(accountId, pctScale);
    let left = available;
    // fixed amounts first, by goal priority
    const fixed = list.filter((a) => a.mode === 'AMOUNT').sort((x, y) => goalById.get(x.goalId)!.priority - goalById.get(y.goalId)!.priority);
    for (const a of fixed) {
      const amount = minDec(a.value, left);
      if (amount.lessThan(a.value)) {
        quality = mergeQuality(quality, qualityIssue('ALLOCATION_EXCEEDS_VALUE', 'ESTIMATED', `Account ${accountId} cannot cover the fixed allocation to "${goalById.get(a.goalId)!.name}".`, { accountId }));
      }
      allocAmounts.set(a, { value: amount, quality: v.quality });
      left = left.minus(amount);
    }
    // percentages apply to what remains after fixed amounts
    let pctUsed = ZERO;
    for (const a of list.filter((x) => x.mode === 'PERCENT')) {
      const amount = left.times(a.value).times(pctScale).div(100);
      pctUsed = pctUsed.plus(amount);
      allocAmounts.set(a, { value: amount, quality: v.quality });
    }
    unallocated.set(accountId, { value: left.minus(pctUsed), quality: v.quality });
  }

  // ---- pace from contributions ---------------------------------------------------------------
  const paceMonths = input.paceMonths ?? 6;
  const shareOf = (a: GoalAllocation): Dec | null => {
    const amount = allocAmounts.get(a)?.value;
    const total = input.accountValues.get(a.accountId)?.value;
    if (a.mode === 'PERCENT') return a.value.div(100).times(pctScaleByAccount.get(a.accountId) ?? dec(1));
    if (!amount || !total || !total.greaterThan(0)) return null;
    return amount.div(total);
  };

  const build = (goal: GoalInput): GoalProgress => {
    const children = input.goals.filter((g) => g.parentId === goal.id && g.status !== 'ARCHIVED').map(build);
    const own = input.allocations.filter((a) => a.goalId === goal.id && isLive(a.goalId));
    let q: Quality = OK;
    let current = ZERO;
    let currentKnown = true;
    const allocations = own.map((a) => {
      const amount = allocAmounts.get(a) ?? { value: ZERO, quality: OK };
      if (amount.value === null) currentKnown = false;
      else current = current.plus(amount.value);
      q = mergeQuality(q, amount.quality);
      return { accountId: a.accountId, mode: a.mode, value: a.value, amount };
    });
    if (goal.manualAmount && !goal.manualAmount.isZero()) {
      current = current.plus(goal.manualAmount);
      q = mergeQuality(q, qualityIssue('MANUAL_AMOUNT', 'ESTIMATED', `"${goal.name}" includes ${goal.manualAmount.toFixed(2)} entered manually (not backed by a tracked account).`));
    }
    for (const c of children) {
      if (c.current.value === null) currentKnown = false;
      else current = current.plus(c.current.value);
      q = mergeQuality(q, c.current.quality);
    }
    const target = goal.targetAmount ?? (children.length && children.every((c) => c.target !== null) ? children.reduce((s, c) => s.plus(c.target!), ZERO) : null);

    // pace
    let monthly: Dec | null = null;
    let source: GoalProgress['pace']['source'] = 'NONE';
    const history: Dec[] = [];
    for (const a of own) {
      const share = shareOf(a);
      const months = (input.monthlyContributions.get(a.accountId) ?? []).slice(-paceMonths);
      if (share === null || months.length === 0) continue;
      months.forEach((m, i) => (history[i] = (history[i] ?? ZERO).plus(m.times(share))));
    }
    if (history.length > 0) {
      monthly = history.reduce((s, x) => s.plus(x), ZERO).div(history.length);
      source = 'HISTORY';
    }
    const childPace = children.map((c) => c.pace.monthly).filter((m): m is Dec => m !== null);
    if (childPace.length) {
      monthly = (monthly ?? ZERO).plus(childPace.reduce((s, x) => s.plus(x), ZERO));
      source = source === 'NONE' ? (children.some((c) => c.pace.source === 'HISTORY') ? 'HISTORY' : 'PLANNED') : source;
    }
    if (monthly === null && goal.monthlyTarget) {
      monthly = goal.monthlyTarget;
      source = 'PLANNED';
    }

    const currentV: Valued<Dec> = currentKnown ? { value: current, quality: q } : { value: null, quality: { ...q, status: 'MISSING' } };
    const remaining = target !== null && currentKnown ? (current.greaterThanOrEqualTo(target) ? ZERO : target.minus(current)) : null;
    const monthsLeft = goal.targetDate ? Math.max(0, calendarMonthsBetween(input.asOf, goal.targetDate)) : null;
    const requiredMonthly = remaining === null ? null : monthsLeft === null ? null : monthsLeft === 0 ? remaining : remaining.div(monthsLeft);

    let projected: LocalDate | null = null;
    if (remaining !== null && remaining.isZero()) projected = input.asOf;
    else if (remaining !== null && monthly !== null && monthly.greaterThan(0)) {
      const needed = remaining.div(monthly).ceil();
      // Beyond 100 years the projection is meaningless: report "not at this pace" instead.
      if (needed.lessThanOrEqualTo(1200)) projected = addMonthsClamped(input.asOf, Number(needed.toFixed(0)));
    }
    const onTrack = goal.targetDate && projected ? projected <= goal.targetDate : goal.targetDate && remaining !== null && !remaining.isZero() ? false : null;

    let status: GoalStatus;
    if (!currentKnown) status = 'UNKNOWN';
    else if (target === null) status = 'NO_TARGET';
    else if (remaining !== null && remaining.isZero()) status = 'ACHIEVED';
    else if (goal.targetDate && goal.targetDate < input.asOf) status = 'OVERDUE';
    else if (!goal.targetDate) status = monthly !== null && monthly.greaterThan(0) ? 'NO_DEADLINE' : 'NO_PROGRESS';
    else if (monthly === null || !monthly.greaterThan(0)) status = 'NO_PROGRESS';
    else status = onTrack ? 'ON_TRACK' : 'BEHIND';

    if (target === null) q = mergeQuality(q, qualityIssue('GOAL_TARGET_MISSING', 'OK', `"${goal.name}" has no target amount yet.`));
    if (source === 'PLANNED') q = mergeQuality(q, qualityIssue('PACE_FROM_PLAN', 'ESTIMATED', `"${goal.name}": projection uses the planned monthly contribution (no contribution history yet).`));

    return {
      goal,
      current: currentV,
      target,
      remaining,
      progress: target && target.greaterThan(0) && currentKnown ? minDec(current.div(target), dec(1)) : null,
      monthsLeft,
      requiredMonthly,
      pace: { monthly, source },
      projectedCompletion: projected,
      onTrack,
      status,
      allocations,
      children,
      quality: q,
    };
  };

  // Roots: live goals without a live parent (an active child of an archived parent stays visible).
  const roots = input.goals
    .filter((g) => g.status !== 'ARCHIVED' && (g.parentId === null || !isLive(g.parentId)))
    .sort((a, b) => a.priority - b.priority)
    .map(build);
  return { goals: roots, unallocated, quality };
}
