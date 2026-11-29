import { type Dec, ONE, ZERO, dec, safeDiv, sumBy } from '../core/decimal';
import { type LocalDate, localDateOf } from '../core/dates';
import { type GroupStats, type StatsOptions, type TradeStats, DIMENSIONS, computeStats, groupStats, hourOfOpen, weekdayOfOpen } from './stats';
import type { TradeUnit } from './types';

export interface BehaviorOptions extends StatsOptions {
  /** Trades per day beyond which additional trades count as overtrading. Default 3. */
  overtradingThreshold?: number;
  /** A trade opened within this many minutes after a losing trade closed (same day) is a revenge candidate. Default 30. */
  revengeWindowMinutes?: number;
  /** Size escalation: volume ≥ factor × previous losing trade's volume. Default 1.5. */
  sizeEscalationFactor?: Dec;
  /** Winner closed before reaching this share of the target distance = early exit. Default 0.9. */
  earlyExitRatio?: Dec;
  /** Loser closed at ≥ this share of the stop distance = held to full stop. Default 0.95. */
  fullStopRatio?: Dec;
  /** Loss larger than this multiple of planned risk = risk exceeded. Default 1.1. */
  riskExceededRatio?: Dec;
}

export interface FlaggedUnit {
  unit: TradeUnit;
  reason: string;
}

export interface BehaviorReport {
  /** Result of the next trade depending on the previous result the same day. */
  sequence: { firstOfDay: TradeStats; afterWin: TradeStats; afterLoss: TradeStats; afterBreakeven: TradeStats };
  /** Trades taken after k consecutive losses (k = 0, 1, 2, 3+), streak counted across days. */
  afterLossStreak: Array<{ streak: string; stats: TradeStats }>;
  /** n-th trade of the day (1, 2, 3, 4, 5+). */
  byIndexInDay: Array<{ index: string; stats: TradeStats }>;
  /** Days grouped by number of trades taken. */
  byTradesPerDay: Array<{ bucket: string; days: number; avgDailyNet: Dec | null; stats: TradeStats }>;
  overtrading: {
    threshold: number;
    days: Array<{ date: LocalDate; trades: number; net: Dec }>;
    tradesBeyondThreshold: number;
    /** Σ net P&L of trades taken after the threshold was reached that day. */
    netBeyondThreshold: Dec;
    statsBeyondThreshold: TradeStats;
  };
  revenge: {
    windowMinutes: number;
    flagged: FlaggedUnit[];
    stats: TradeStats;
    others: TradeStats;
    sizeEscalations: number;
  };
  dayAfter: { losingDay: TradeStats; winningDay: TradeStats; avgTradesAfterLosingDay: Dec | null; avgTradesAfterWinningDay: Dec | null };
  bias: { withBias: TradeStats; againstBias: TradeStats; noBias: TradeStats };
  directionFlips: { days: Array<{ date: LocalDate; instrument: string; flips: number }>; daysWithFlips: number };
  exits: {
    winnersWithTarget: number;
    earlyExits: FlaggedUnit[];
    /** Average share of the planned target distance captured by winners. */
    avgTargetCaptured: Dec | null;
    /** R left on the table by early exits (needs a stop). */
    rLeftOnTable: Dec | null;
    losersWithStop: number;
    fullStopLosers: FlaggedUnit[];
    cutEarlyLosers: number;
    avgStopUsed: Dec | null;
  };
  risk: {
    losersWithPlannedRisk: number;
    exceeded: FlaggedUnit[];
    /** Average |loss| / planned risk over losers. */
    avgLossToPlannedRisk: Dec | null;
  };
  byHour: GroupStats[];
  byWeekday: GroupStats[];
  bySession: GroupStats[];
  bySignal: GroupStats[];
  bySignalProvider: GroupStats[];
  byTag: GroupStats[];
  byPlanAdherence: GroupStats[];
}

export function analyzeBehavior(units: TradeUnit[], options: BehaviorOptions): BehaviorReport {
  const tz = options.timeZone;
  const threshold = options.overtradingThreshold ?? 3;
  const windowMin = options.revengeWindowMinutes ?? 30;
  const escalation = options.sizeEscalationFactor ?? dec('1.5');
  const earlyRatio = options.earlyExitRatio ?? dec('0.9');
  const fullStopRatio = options.fullStopRatio ?? dec('0.95');
  const riskRatio = options.riskExceededRatio ?? dec('1.1');
  const stats = (list: TradeUnit[]) => computeStats(list, options);

  const closed = units.filter((u) => u.status === 'CLOSED').sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime());
  const dayOf = (u: TradeUnit) => localDateOf(u.openedAt, tz);

  // ---- previous result known at entry (same day) & loss streaks ------------------
  const byClose = [...closed].sort((a, b) => a.closedAt!.getTime() - b.closedAt!.getTime());
  const seq = { firstOfDay: [] as TradeUnit[], afterWin: [] as TradeUnit[], afterLoss: [] as TradeUnit[], afterBreakeven: [] as TradeUnit[] };
  const streakBuckets = new Map<string, TradeUnit[]>([['0', []], ['1', []], ['2', []], ['3+', []]]);
  const revengeFlagged: FlaggedUnit[] = [];
  let sizeEscalations = 0;

  /** Number of units closed at or before `t` (binary search over close times). */
  const closedBefore = (t: number): number => {
    let lo = 0;
    let hi = byClose.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (byClose[mid]!.closedAt!.getTime() <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  for (const u of closed) {
    // Results known when this trade was opened: units closed at or before its open time.
    let end = closedBefore(u.openedAt.getTime());
    while (end > 0 && byClose[end - 1] === u) end--; // a unit cannot precede itself
    const lastAny = end > 0 ? byClose[end - 1]! : undefined;
    const last = lastAny && localDateOf(lastAny.closedAt!, tz) === dayOf(u) ? lastAny : undefined;
    if (!last) seq.firstOfDay.push(u);
    else if (last.outcome === 'WIN') seq.afterWin.push(u);
    else if (last.outcome === 'LOSS') seq.afterLoss.push(u);
    else seq.afterBreakeven.push(u);

    let streak = 0;
    for (let i = end - 1; i >= 0; i--) {
      const p = byClose[i]!;
      if (p === u) continue;
      const o = p.outcome;
      if (o === 'BREAKEVEN') continue;
      if (o === 'LOSS') streak++;
      else break;
    }
    streakBuckets.get(streak >= 3 ? '3+' : String(streak))!.push(u);

    if (last && last.outcome === 'LOSS') {
      const gapMin = (u.openedAt.getTime() - last.closedAt!.getTime()) / 60_000;
      if (gapMin <= windowMin) {
        const escalated = last.volumeOpened.greaterThan(0) && u.volumeOpened.greaterThanOrEqualTo(last.volumeOpened.times(escalation));
        if (escalated) sizeEscalations++;
        revengeFlagged.push({
          unit: u,
          reason: `Opened ${Math.round(gapMin)} min after a loss${escalated ? `, with ${u.volumeOpened.div(last.volumeOpened).toFixed(1)}× the size` : ''}`,
        });
      }
    }
  }

  // ---- per-day structure --------------------------------------------------------
  const days = new Map<LocalDate, TradeUnit[]>();
  for (const u of closed) {
    const list = days.get(dayOf(u)) ?? [];
    list.push(u);
    days.set(dayOf(u), list);
  }
  const indexBuckets = new Map<string, TradeUnit[]>([['1', []], ['2', []], ['3', []], ['4', []], ['5+', []]]);
  const countBuckets = new Map<string, { days: number; units: TradeUnit[]; net: Dec }>(
    ['1', '2', '3', '4-5', '6+'].map((k) => [k, { days: 0, units: [], net: ZERO }]),
  );
  const beyond: TradeUnit[] = [];
  const overDays: Array<{ date: LocalDate; trades: number; net: Dec }> = [];
  const flips: Array<{ date: LocalDate; instrument: string; flips: number }> = [];

  for (const [date, list] of [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    list.forEach((u, i) => {
      indexBuckets.get(i + 1 >= 5 ? '5+' : String(i + 1))!.push(u);
      if (i + 1 > threshold) beyond.push(u);
    });
    const n = list.length;
    const bucket = n >= 6 ? '6+' : n >= 4 ? '4-5' : String(n);
    const b = countBuckets.get(bucket)!;
    b.days++;
    b.units.push(...list);
    const net = sumBy(list, (u) => u.netPnl);
    b.net = b.net.plus(net);
    if (n > threshold) overDays.push({ date, trades: n, net });

    const byInstrument = new Map<string, TradeUnit[]>();
    for (const u of list) {
      const l = byInstrument.get(u.instrument) ?? [];
      l.push(u);
      byInstrument.set(u.instrument, l);
    }
    for (const [instrument, l] of byInstrument) {
      let f = 0;
      for (let i = 1; i < l.length; i++) {
        if (l[i]!.direction !== 'MIXED' && l[i - 1]!.direction !== 'MIXED' && l[i]!.direction !== l[i - 1]!.direction) f++;
      }
      if (f > 0) flips.push({ date, instrument, flips: f });
    }
  }

  // ---- day after a losing / winning day -----------------------------------------
  const orderedDays = [...days.keys()].sort();
  const afterLosingDay: TradeUnit[] = [];
  const afterWinningDay: TradeUnit[] = [];
  let daysAfterLoss = 0;
  let daysAfterWin = 0;
  for (let i = 1; i < orderedDays.length; i++) {
    const prevNet = sumBy(days.get(orderedDays[i - 1]!)!, (u) => u.netPnl);
    const today = days.get(orderedDays[i]!)!;
    if (prevNet.lessThan(0)) {
      afterLosingDay.push(...today);
      daysAfterLoss++;
    } else if (prevNet.greaterThan(0)) {
      afterWinningDay.push(...today);
      daysAfterWin++;
    }
  }

  // ---- bias -----------------------------------------------------------------------
  const withBias: TradeUnit[] = [];
  const againstBias: TradeUnit[] = [];
  const noBias: TradeUnit[] = [];
  for (const u of closed) {
    if (!u.bias || u.bias === 'NEUTRAL' || u.direction === 'MIXED') noBias.push(u);
    else if ((u.bias === 'LONG' && u.direction === 'BUY') || (u.bias === 'SHORT' && u.direction === 'SELL')) withBias.push(u);
    else againstBias.push(u);
  }

  // ---- exits ------------------------------------------------------------------------
  const earlyExits: FlaggedUnit[] = [];
  const fullStops: FlaggedUnit[] = [];
  let winnersWithTarget = 0;
  let losersWithStop = 0;
  let cutEarly = 0;
  let capturedSum = ZERO;
  let stopUsedSum = ZERO;
  let rLeft = ZERO;
  let rLeftCount = 0;
  for (const u of closed) {
    if (u.direction === 'MIXED' || !u.avgEntry || !u.avgExit) continue;
    const sign = u.direction === 'BUY' ? ONE : ONE.negated();
    const entryRef = u.plannedEntry ?? u.avgEntry;
    const achieved = u.avgExit.minus(u.avgEntry).times(sign);
    const targetDist = u.takeProfit ? u.takeProfit.minus(entryRef).times(sign) : null;
    const riskDist = u.stopLoss ? entryRef.minus(u.stopLoss).times(sign) : null;
    if (u.outcome === 'WIN' && targetDist && targetDist.greaterThan(0)) {
      winnersWithTarget++;
      const captured = achieved.div(targetDist);
      capturedSum = capturedSum.plus(captured);
      if (captured.lessThan(earlyRatio)) {
        earlyExits.push({ unit: u, reason: `Captured ${captured.times(100).toFixed(0)} % of the planned target distance` });
        if (riskDist && riskDist.greaterThan(0)) {
          rLeft = rLeft.plus(targetDist.minus(achieved).div(riskDist));
          rLeftCount++;
        }
      }
    }
    if (u.outcome === 'LOSS' && riskDist && riskDist.greaterThan(0)) {
      losersWithStop++;
      const used = achieved.negated().div(riskDist);
      stopUsedSum = stopUsedSum.plus(used);
      if (used.greaterThanOrEqualTo(fullStopRatio) || u.closeReasons.includes('SL')) {
        fullStops.push({ unit: u, reason: `Loss used ${used.times(100).toFixed(0)} % of the stop distance` });
      } else if (used.lessThan(dec('0.5'))) {
        cutEarly++;
      }
    }
  }

  // ---- risk discipline ------------------------------------------------------------------
  const riskExceeded: FlaggedUnit[] = [];
  const losersWithRisk = closed.filter((u) => u.outcome === 'LOSS' && u.plannedRisk);
  let lossToRiskSum = ZERO;
  for (const u of losersWithRisk) {
    const ratio = u.netPnl.abs().div(u.plannedRisk!);
    lossToRiskSum = lossToRiskSum.plus(ratio);
    if (ratio.greaterThan(riskRatio)) riskExceeded.push({ unit: u, reason: `Lost ${ratio.toFixed(2)}× the planned risk` });
  }

  const revengeSet = new Set(revengeFlagged.map((f) => f.unit));
  return {
    sequence: {
      firstOfDay: stats(seq.firstOfDay),
      afterWin: stats(seq.afterWin),
      afterLoss: stats(seq.afterLoss),
      afterBreakeven: stats(seq.afterBreakeven),
    },
    afterLossStreak: [...streakBuckets.entries()].map(([streak, list]) => ({ streak, stats: stats(list) })),
    byIndexInDay: [...indexBuckets.entries()].map(([index, list]) => ({ index, stats: stats(list) })),
    byTradesPerDay: [...countBuckets.entries()].map(([bucket, b]) => ({
      bucket,
      days: b.days,
      avgDailyNet: b.days ? b.net.div(b.days) : null,
      stats: stats(b.units),
    })),
    overtrading: {
      threshold,
      days: overDays,
      tradesBeyondThreshold: beyond.length,
      netBeyondThreshold: sumBy(beyond, (u) => u.netPnl),
      statsBeyondThreshold: stats(beyond),
    },
    revenge: {
      windowMinutes: windowMin,
      flagged: revengeFlagged,
      stats: stats(revengeFlagged.map((f) => f.unit)),
      others: stats(closed.filter((u) => !revengeSet.has(u))),
      sizeEscalations,
    },
    dayAfter: {
      losingDay: stats(afterLosingDay),
      winningDay: stats(afterWinningDay),
      avgTradesAfterLosingDay: safeDiv(dec(afterLosingDay.length), dec(daysAfterLoss)),
      avgTradesAfterWinningDay: safeDiv(dec(afterWinningDay.length), dec(daysAfterWin)),
    },
    bias: { withBias: stats(withBias), againstBias: stats(againstBias), noBias: stats(noBias) },
    directionFlips: { days: flips, daysWithFlips: new Set(flips.map((f) => f.date)).size },
    exits: {
      winnersWithTarget,
      earlyExits,
      avgTargetCaptured: winnersWithTarget ? capturedSum.div(winnersWithTarget) : null,
      rLeftOnTable: rLeftCount ? rLeft : null,
      losersWithStop,
      fullStopLosers: fullStops,
      cutEarlyLosers: cutEarly,
      avgStopUsed: losersWithStop ? stopUsedSum.div(losersWithStop) : null,
    },
    risk: {
      losersWithPlannedRisk: losersWithRisk.length,
      exceeded: riskExceeded,
      avgLossToPlannedRisk: losersWithRisk.length ? lossToRiskSum.div(losersWithRisk.length) : null,
    },
    byHour: groupStats(closed, hourOfOpen(tz), options).sort((a, b) => (a.key < b.key ? -1 : 1)),
    byWeekday: groupStats(closed, weekdayOfOpen(tz), options),
    bySession: groupStats(closed, DIMENSIONS.session, options),
    bySignal: groupStats(closed, DIMENSIONS.signalSource, options),
    bySignalProvider: groupStats(closed, DIMENSIONS.signalProvider, options),
    byTag: groupStats(closed, DIMENSIONS.tag, options),
    byPlanAdherence: groupStats(closed, DIMENSIONS.followedPlan, options),
  };
}
