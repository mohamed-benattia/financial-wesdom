import { type Dec, ZERO, sumBy } from '../core/decimal';
import { type Quality, type Valued, OK, mergeQuality, missing, qualityIssue, valued } from '../core/quality';
import { drawdown, type DrawdownResult } from './drawdown';
import { type FlowPoint, annualize, modifiedDietz, netPnl, periodDays, periodRateFromAnnual, returnOnNetInvested, xirr } from './returns';
import { type TwrPoint, timeWeightedReturn } from './twr';

export interface PerformanceFlow extends FlowPoint {
  /** Scope value immediately before this flow (needed for TWR). */
  valueBefore?: Valued<Dec>;
}

export interface PerformanceInput {
  start: Date;
  end: Date;
  startValue: Valued<Dec>;
  endValue: Valued<Dec>;
  /** External (+ third-party) flows in (start, end], positive = into the scope. */
  flows: PerformanceFlow[];
  /** Optional plain valuation points (no flow) improving TWR index & drawdown resolution. */
  valuations?: Array<{ at: Date; value: Valued<Dec> }>;
}

export interface PerformanceReport {
  start: Date;
  end: Date;
  days: number;
  startValue: Valued<Dec>;
  endValue: Valued<Dec>;
  contributions: Dec;
  withdrawals: Dec;
  netFlows: Dec;
  /** V_end − V_start − net flows. */
  netPnl: Valued<Dec>;
  /** net P&L ÷ (V_start + net flows). */
  returnOnNetInvested: Valued<Dec>;
  modifiedDietz: Valued<Dec>;
  /** Cumulative time-weighted return over the period. */
  twr: Valued<Dec>;
  twrAnnualized: Valued<Dec>;
  /** Money-weighted return as an annual rate (XIRR). */
  xirr: Valued<Dec>;
  /** Money-weighted return over the period (XIRR de-annualised). */
  mwrPeriod: Valued<Dec>;
  twrIndex: Array<{ at: Date; index: Dec }>;
  twrDrawdown: DrawdownResult;
  quality: Quality;
}

/**
 * Full, explicitly labelled performance report for any scope.
 * Every figure is cash-flow adjusted. Missing inputs produce MISSING figures with
 * reasons, never zeros.
 */
export function analyzePerformance(input: PerformanceInput): PerformanceReport {
  const flows = input.flows
    .filter((f) => f.at.getTime() > input.start.getTime() && f.at.getTime() <= input.end.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const contributions = sumBy(flows.filter((f) => f.amount.greaterThan(0)), (f) => f.amount);
  const withdrawals = sumBy(flows.filter((f) => f.amount.lessThan(0)), (f) => f.amount.negated());
  const netFlows = contributions.minus(withdrawals);
  const days = periodDays(input.start, input.end);
  const baseQuality = mergeQuality(input.startValue.quality, input.endValue.quality);

  const empty = (code: string, message: string) => missing<Dec>(code, message);
  if (input.startValue.value === null || input.endValue.value === null) {
    const reason = mergeQuality(baseQuality, qualityIssue('VALUATION_MISSING', 'MISSING', 'Start or end valuation is missing.'));
    const m: Valued<Dec> = { value: null, quality: reason };
    return {
      start: input.start,
      end: input.end,
      days,
      startValue: input.startValue,
      endValue: input.endValue,
      contributions,
      withdrawals,
      netFlows,
      netPnl: m,
      returnOnNetInvested: m,
      modifiedDietz: m,
      twr: m,
      twrAnnualized: m,
      xirr: m,
      mwrPeriod: m,
      twrIndex: [],
      twrDrawdown: { peak: null, max: null, current: null },
      quality: reason,
    };
  }

  const v0 = input.startValue.value;
  const v1 = input.endValue.value;
  const withQ = (v: Valued<Dec>): Valued<Dec> => ({ value: v.value, quality: mergeQuality(baseQuality, v.quality) });

  const pnl = withQ(valued(netPnl(v0, v1, flows)));
  const roni = withQ(returnOnNetInvested(v0, v1, flows));
  const dietz = withQ(modifiedDietz({ start: input.start, end: input.end, startValue: v0, endValue: v1, flows }));

  // --- TWR -----------------------------------------------------------------
  let twr: Valued<Dec>;
  let twrIndex: Array<{ at: Date; index: Dec }> = [];
  const missingBefore = flows.filter((f) => !f.valueBefore || f.valueBefore.value === null);
  if (missingBefore.length > 0) {
    twr = empty('TWR_NEEDS_VALUATIONS', `${missingBefore.length} flow(s) have no valuation just before them: time-weighted return unavailable (see Modified Dietz).`);
  } else {
    const points: TwrPoint[] = [{ at: input.start, valueBefore: v0, flow: ZERO, quality: input.startValue.quality }];
    for (const f of flows) points.push({ at: f.at, valueBefore: f.valueBefore!.value!, flow: f.amount, quality: f.valueBefore!.quality });
    for (const v of input.valuations ?? []) {
      if (v.value.value === null) continue;
      if (v.at.getTime() <= input.start.getTime() || v.at.getTime() >= input.end.getTime()) continue;
      points.push({ at: v.at, valueBefore: v.value.value, flow: ZERO, quality: v.value.quality });
    }
    points.push({ at: input.end, valueBefore: v1, flow: ZERO, quality: input.endValue.quality });
    const result = timeWeightedReturn(points);
    twr = withQ(result.rate);
    twrIndex = result.index;
  }
  const twrAnnualized: Valued<Dec> =
    twr.value === null ? twr : withQ(annualize(twr.value, days));

  // --- XIRR (investor perspective: contributions negative) ------------------
  const xirrFlows: Array<{ at: Date; amount: Dec }> = [];
  if (!v0.isZero()) xirrFlows.push({ at: input.start, amount: v0.negated() });
  for (const f of flows) xirrFlows.push({ at: f.at, amount: f.amount.negated() });
  if (!v1.isZero()) xirrFlows.push({ at: input.end, amount: v1 });
  const irr = withQ(xirr(xirrFlows));
  const mwrPeriod: Valued<Dec> = irr.value === null ? irr : { value: periodRateFromAnnual(irr.value, days), quality: irr.quality };

  const quality = mergeQuality(baseQuality, pnl.quality);
  return {
    start: input.start,
    end: input.end,
    days,
    startValue: input.startValue,
    endValue: input.endValue,
    contributions,
    withdrawals,
    netFlows,
    netPnl: pnl,
    returnOnNetInvested: roni,
    modifiedDietz: dietz,
    twr,
    twrAnnualized,
    xirr: irr,
    mwrPeriod,
    twrIndex,
    twrDrawdown: drawdown(twrIndex.map((p) => ({ at: p.at, value: p.index })), 'RELATIVE'),
    quality: quality === OK ? OK : quality,
  };
}
