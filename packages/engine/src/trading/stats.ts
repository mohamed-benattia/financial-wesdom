import { type Dec, ZERO, dec, safeDiv, sumBy } from '../core/decimal';
import { isoWeekKey, localDateOf, localHourOf, isoWeekday } from '../core/dates';
import { type Quality, OK, mergeQuality, qualityIssue } from '../core/quality';
import type { TradeUnit } from './types';

export interface TradeStats {
  currency: string;
  /** Closed units only (open units are excluded from every figure). */
  count: number;
  open: number;
  wins: number;
  losses: number;
  breakevens: number;
  /** wins / count. */
  winRate: Dec | null;
  /** wins / (wins + losses) — ignores break-evens. */
  winRateExBreakeven: Dec | null;
  grossPnl: Dec;
  commission: Dec;
  swap: Dec;
  netPnl: Dec;
  /** Σ net of winning units. */
  grossProfit: Dec;
  /** Σ net of losing units (≤ 0). */
  grossLoss: Dec;
  /** grossProfit / |grossLoss|; null when there is no loss. */
  profitFactor: Dec | null;
  avgWin: Dec | null;
  avgLoss: Dec | null;
  /** avgWin / |avgLoss| — realised reward-to-risk. */
  payoffRatio: Dec | null;
  /** Average net result per trade. */
  expectancy: Dec | null;
  /** Average R multiple over units with a planned risk. */
  expectancyR: Dec | null;
  unitsWithR: number;
  largestWin: Dec | null;
  largestLoss: Dec | null;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  currentStreak: { outcome: 'WIN' | 'LOSS' | null; length: number };
  avgHoldingMinutes: number | null;
  avgHoldingMinutesWin: number | null;
  avgHoldingMinutesLoss: number | null;
  activeDays: number;
  tradesPerActiveDay: Dec | null;
  activeWeeks: number;
  tradesPerActiveWeek: Dec | null;
  firstAt: Date | null;
  lastAt: Date | null;
  quality: Quality;
}

export interface StatsOptions {
  timeZone: string;
}

/** Performance statistics over closed units (chronological by close time). */
export function computeStats(units: TradeUnit[], options: StatsOptions): TradeStats {
  const closed = units.filter((u) => u.status === 'CLOSED').sort((a, b) => a.closedAt!.getTime() - b.closedAt!.getTime());
  const open = units.length - closed.length;
  const currencies = new Set(closed.map((u) => u.currency));
  let quality: Quality = mergeQuality(...closed.map((u) => u.quality));
  if (currencies.size > 1) {
    quality = mergeQuality(quality, qualityIssue('MIXED_CURRENCIES', 'MISSING', `Statistics mix ${[...currencies].join(', ')}: convert units to one currency first.`));
  }
  const wins = closed.filter((u) => u.outcome === 'WIN');
  const losses = closed.filter((u) => u.outcome === 'LOSS');
  const bes = closed.filter((u) => u.outcome === 'BREAKEVEN');
  const count = closed.length;
  const grossProfit = sumBy(wins, (u) => u.netPnl);
  const grossLoss = sumBy(losses, (u) => u.netPnl);
  const netPnl = sumBy(closed, (u) => u.netPnl);
  const avgWin = wins.length ? grossProfit.div(wins.length) : null;
  const avgLoss = losses.length ? grossLoss.div(losses.length) : null;
  const withR = closed.filter((u) => u.rMultiple !== null);

  let maxW = 0;
  let maxL = 0;
  let run = 0;
  let runType: 'WIN' | 'LOSS' | null = null;
  for (const u of closed) {
    if (u.outcome === 'BREAKEVEN') continue; // break-evens neither extend nor break a streak
    const t = u.outcome as 'WIN' | 'LOSS';
    if (t === runType) run++;
    else {
      runType = t;
      run = 1;
    }
    if (t === 'WIN') maxW = Math.max(maxW, run);
    else maxL = Math.max(maxL, run);
  }

  const avgMinutes = (list: TradeUnit[]): number | null => {
    const xs = list.map((u) => u.holdingMinutes).filter((m): m is number => m !== null);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };

  const days = new Set(closed.map((u) => localDateOf(u.closedAt!, options.timeZone)));
  const weeks = new Set([...days].map((d) => isoWeekKey(d)));

  return {
    currency: currencies.size === 1 ? [...currencies][0]! : currencies.size === 0 ? '' : 'MIXED',
    count,
    open,
    wins: wins.length,
    losses: losses.length,
    breakevens: bes.length,
    winRate: count ? dec(wins.length).div(count) : null,
    winRateExBreakeven: wins.length + losses.length ? dec(wins.length).div(wins.length + losses.length) : null,
    grossPnl: sumBy(closed, (u) => u.grossPnl),
    commission: sumBy(closed, (u) => u.commission),
    swap: sumBy(closed, (u) => u.swap),
    netPnl,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss.isZero() ? null : grossProfit.div(grossLoss.abs()),
    avgWin,
    avgLoss,
    payoffRatio: avgWin && avgLoss && !avgLoss.isZero() ? avgWin.div(avgLoss.abs()) : null,
    expectancy: count ? netPnl.div(count) : null,
    expectancyR: withR.length ? sumBy(withR, (u) => u.rMultiple!).div(withR.length) : null,
    unitsWithR: withR.length,
    largestWin: wins.length ? wins.reduce((m, u) => (u.netPnl.greaterThan(m) ? u.netPnl : m), wins[0]!.netPnl) : null,
    largestLoss: losses.length ? losses.reduce((m, u) => (u.netPnl.lessThan(m) ? u.netPnl : m), losses[0]!.netPnl) : null,
    maxConsecutiveWins: maxW,
    maxConsecutiveLosses: maxL,
    currentStreak: { outcome: runType, length: runType ? run : 0 },
    avgHoldingMinutes: avgMinutes(closed),
    avgHoldingMinutesWin: avgMinutes(wins),
    avgHoldingMinutesLoss: avgMinutes(losses),
    activeDays: days.size,
    tradesPerActiveDay: safeDiv(dec(count), dec(days.size)),
    activeWeeks: weeks.size,
    tradesPerActiveWeek: safeDiv(dec(count), dec(weeks.size)),
    firstAt: closed[0]?.closedAt ?? null,
    lastAt: closed[closed.length - 1]?.closedAt ?? null,
    quality: quality === OK ? OK : quality,
  };
}

export interface GroupStats {
  key: string;
  stats: TradeStats;
}

/**
 * Statistics per group. `keyOf` may return several keys (e.g. tags) or null to skip.
 * Groups are sorted by net P&L descending.
 */
export function groupStats(units: TradeUnit[], keyOf: (u: TradeUnit) => string | string[] | null, options: StatsOptions): GroupStats[] {
  const groups = new Map<string, TradeUnit[]>();
  for (const u of units) {
    const k = keyOf(u);
    if (k === null) continue;
    for (const key of Array.isArray(k) ? k : [k]) {
      const list = groups.get(key) ?? [];
      list.push(u);
      groups.set(key, list);
    }
  }
  return [...groups.entries()]
    .map(([key, list]) => ({ key, stats: computeStats(list, options) }))
    .sort((a, b) => b.stats.netPnl.comparedTo(a.stats.netPnl));
}

/** Standard breakdown dimensions. */
export const DIMENSIONS = {
  instrument: (u: TradeUnit) => u.instrument,
  direction: (u: TradeUnit) => (u.direction === 'BUY' ? 'Long (BUY)' : u.direction === 'SELL' ? 'Short (SELL)' : 'Mixed'),
  account: (u: TradeUnit) => u.accountIds,
  strategy: (u: TradeUnit) => u.strategy ?? 'Unspecified',
  session: (u: TradeUnit) => u.session ?? 'Unspecified',
  signalSource: (u: TradeUnit) => (u.signalSource === 'SIGNAL' ? 'Signal' : u.signalSource === 'SELF' ? 'Self-directed' : 'Unspecified'),
  signalProvider: (u: TradeUnit) => (u.signalSource === 'SIGNAL' ? (u.signalProvider ?? 'Unknown provider') : null),
  tag: (u: TradeUnit) => (u.tags.length ? u.tags : ['Untagged']),
  followedPlan: (u: TradeUnit) => (u.followedPlan === true ? 'Followed plan' : u.followedPlan === false ? 'Deviated from plan' : 'Not assessed'),
} as const;

export function monthOf(timeZone: string) {
  return (u: TradeUnit): string | null => (u.closedAt ? localDateOf(u.closedAt, timeZone).slice(0, 7) : null);
}

export function hourOfOpen(timeZone: string) {
  return (u: TradeUnit): string => String(localHourOf(u.openedAt, timeZone)).padStart(2, '0') + ':00';
}

export function weekdayOfOpen(timeZone: string) {
  const names = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return (u: TradeUnit): string => names[isoWeekday(localDateOf(u.openedAt, timeZone))]!;
}

/** Zero-safe sum of net P&L (exported for callers building custom breakdowns). */
export function totalNet(units: TradeUnit[]): Dec {
  return units.reduce((acc, u) => acc.plus(u.netPnl), ZERO);
}
