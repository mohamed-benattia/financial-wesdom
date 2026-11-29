import { type Dec, ONE, ZERO, dec, sumBy } from '../core/decimal';
import { daysBetweenInstants } from '../core/dates';
import { type Valued, OK, missing, qualityIssue, valued } from '../core/quality';

/** A flow INTO the measured scope is positive; out of the scope is negative. */
export interface FlowPoint {
  at: Date;
  amount: Dec;
}

/** Net P&L = V_end − V_start − Σ net flows. The only honest "how much did I make". */
export function netPnl(startValue: Dec, endValue: Dec, flows: Iterable<FlowPoint>): Dec {
  return endValue.minus(startValue).minus(sumBy(flows, (f) => f.amount));
}

/**
 * Simple return on net invested capital = net P&L ÷ (V_start + Σ net flows).
 * Intuitive ("I put in 700 net, I made 150 → 21.4 %") but distorted when large
 * withdrawals shrink the denominator; undefined when net invested ≤ 0.
 */
export function returnOnNetInvested(startValue: Dec, endValue: Dec, flows: FlowPoint[]): Valued<Dec> {
  const invested = startValue.plus(sumBy(flows, (f) => f.amount));
  if (!invested.greaterThan(0)) {
    return missing(
      'NET_INVESTED_NOT_POSITIVE',
      'Net invested capital is zero or negative (more was withdrawn than deposited): a simple return is not meaningful.',
    );
  }
  return valued(netPnl(startValue, endValue, flows).div(invested));
}

/**
 * Modified Dietz return over [start, end]:
 *   (V1 − V0 − ΣF) / (V0 + Σ wᵢFᵢ),  wᵢ = (end − tᵢ) / (end − start)
 * Approximates the money-weighted return without intermediate valuations.
 */
export function modifiedDietz(input: {
  start: Date;
  end: Date;
  startValue: Dec;
  endValue: Dec;
  flows: FlowPoint[];
}): Valued<Dec> {
  const total = input.end.getTime() - input.start.getTime();
  if (total <= 0) return missing('PERIOD_EMPTY', 'The period has no duration.');
  let weighted = ZERO;
  for (const f of input.flows) {
    const t = f.at.getTime();
    if (t < input.start.getTime() || t > input.end.getTime()) continue;
    const w = dec(input.end.getTime() - t).div(total);
    weighted = weighted.plus(w.times(f.amount));
  }
  const denominator = input.startValue.plus(weighted);
  if (!denominator.greaterThan(0)) {
    return missing('DIETZ_DENOMINATOR_NOT_POSITIVE', 'Average capital invested is zero or negative over the period.');
  }
  const inPeriod = input.flows.filter((f) => f.at >= input.start && f.at <= input.end);
  return valued(netPnl(input.startValue, input.endValue, inPeriod).div(denominator));
}

/**
 * Annualise a period return. Following GIPS, periods shorter than one year are NOT
 * annualised (an annualised 3-week return is meaningless) → MISSING with reason.
 */
export function annualize(periodReturn: Dec, days: number): Valued<Dec> {
  if (days < 365) {
    return missing('NOT_ANNUALIZED_SHORT_PERIOD', `Period of ${Math.round(days)} days is shorter than one year: not annualised.`);
  }
  const base = ONE.plus(periodReturn);
  if (base.lessThan(0)) return missing('ANNUALIZE_TOTAL_LOSS', 'Loss exceeds 100 %: cannot annualise.');
  if (base.isZero()) return valued(dec(-1));
  return valued(base.pow(dec(365).div(days)).minus(ONE));
}

/** Convert an annual rate into the equivalent return over `days`. */
export function periodRateFromAnnual(annualRate: Dec, days: number): Dec {
  return ONE.plus(annualRate).pow(dec(days).div(365)).minus(ONE);
}

/**
 * XIRR (money-weighted return), Excel-compatible day count (actual/365).
 * Flows are from the INVESTOR's perspective: money put in is NEGATIVE, money
 * taken out and the terminal value are POSITIVE.
 *
 * Numerics: solved for x = ln(1 + r), which is well-conditioned even for near-total
 * losses (r → −100 %), with a log-sum-exp normalisation so long time spans cannot
 * overflow. Newton's method first, then bisection on a sign-changing bracket.
 * The root is solved in double precision (it is a rate, not an amount); the returned
 * rate is exp(x) − 1 computed with 40-digit decimals. Returns MISSING when no
 * solution exists.
 */
export function xirr(
  flows: Array<{ at: Date; amount: Dec }>,
  options: { guess?: number; tolerance?: number; maxIterations?: number } = {},
): Valued<Dec> {
  const items = flows.filter((f) => !f.amount.isZero()).map((f) => ({ t: f.at.getTime(), c: f.amount.toNumber() }));
  if (items.length < 2 || !items.some((i) => i.c > 0) || !items.some((i) => i.c < 0)) {
    return missing('XIRR_NEEDS_BOTH_SIGNS', 'XIRR needs at least one outflow and one inflow.');
  }
  const t0 = Math.min(...items.map((i) => i.t));
  const spanDays = (Math.max(...items.map((i) => i.t)) - t0) / 86_400_000;
  if (spanDays <= 0) return missing('XIRR_ZERO_SPAN', 'All cash flows are on the same date: no rate can be computed.');
  const ex = items.map((i) => ({ e: (i.t - t0) / 86_400_000 / 365, c: i.c }));
  const tolerance = options.tolerance ?? 1e-12;

  /** NPV(x) and dNPV/dx scaled by a positive factor exp(−M) (roots and Newton steps unchanged). */
  const evaluate = (x: number): { g: number; dg: number; magnitude: number } => {
    let m = -Infinity;
    for (const it of ex) m = Math.max(m, -it.e * x);
    let g = 0;
    let dg = 0;
    let magnitude = 0;
    for (const it of ex) {
      const w = Math.exp(-it.e * x - m);
      g += it.c * w;
      dg -= it.e * it.c * w;
      magnitude += Math.abs(it.c) * w;
    }
    return { g, dg, magnitude };
  };
  const converged = (v: { g: number; magnitude: number }): boolean => Math.abs(v.g) <= tolerance * v.magnitude;

  // 1) Newton on x = ln(1 + r)
  let x = Math.log1p(options.guess ?? 0.1);
  for (let i = 0; i < (options.maxIterations ?? 100); i++) {
    const v = evaluate(x);
    if (converged(v)) return finish(x);
    if (!Number.isFinite(v.dg) || v.dg === 0) break;
    const next = x - v.g / v.dg;
    if (!Number.isFinite(next) || Math.abs(next) > 200) break;
    if (Math.abs(next - x) < 1e-15) return finish(next);
    x = next;
  }

  // 2) Bisection on a sign-changing bracket
  let lo = -100;
  let hi = 100;
  let glo = evaluate(lo).g;
  const ghi = evaluate(hi).g;
  if (!Number.isFinite(glo) || !Number.isFinite(ghi) || Math.sign(glo) === Math.sign(ghi)) {
    return missing('XIRR_NO_SOLUTION', 'No internal rate of return exists for these cash flows.');
  }
  for (let i = 0; i < 500; i++) {
    const mid = (lo + hi) / 2;
    const v = evaluate(mid);
    if (converged(v) || hi - lo < 1e-15) return finish(mid);
    if (Math.sign(v.g) === Math.sign(glo)) {
      lo = mid;
      glo = v.g;
    } else {
      hi = mid;
    }
  }
  return finish((lo + hi) / 2);

  function finish(logGrowth: number): Valued<Dec> {
    const value = dec(logGrowth).exp().minus(ONE);
    if (spanDays < 365) {
      return valued(
        value,
        qualityIssue(
          'XIRR_SHORT_PERIOD',
          'OK',
          `XIRR is an annual rate; over ${Math.round(spanDays)} days it can look extreme. See the period money-weighted return.`,
        ),
      );
    }
    return valued(value, OK);
  }
}

/** Days between two instants (fractional). */
export function periodDays(start: Date, end: Date): number {
  return daysBetweenInstants(start, end);
}
