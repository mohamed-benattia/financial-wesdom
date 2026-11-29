import { type Dec, ONE, ZERO, maxDec } from '../core/decimal';
import { type Quality, type Valued, OK, mergeQuality, missing, qualityIssue } from '../core/quality';

/**
 * A valuation point for time-weighted return.
 * `valueBefore` is the scope value immediately BEFORE `flow` is applied at `at`.
 * Use flow = 0 for plain valuation points (they improve drawdown accuracy).
 */
export interface TwrPoint {
  at: Date;
  valueBefore: Dec;
  flow: Dec;
  quality?: Quality;
}

export interface TwrResult {
  /** Cumulative TWR over the whole series (not annualised). */
  rate: Valued<Dec>;
  /** Performance index (starts at 1) after each point — cash-flow neutral, used for drawdown. */
  index: Array<{ at: Date; index: Dec }>;
  subPeriods: number;
}

/**
 * Time-weighted return: chain-links sub-period returns between external flows,
 * so deposits and withdrawals have NO influence on the result. Measures the
 * strategy, not the timing of your deposits.
 *
 *   rᵢ = valueBeforeᵢ / (valueBeforeᵢ₋₁ + flowᵢ₋₁) − 1,   TWR = Π(1 + rᵢ) − 1
 *
 * Edge cases are flagged, never hidden:
 *  - empty capital between flows (base 0 and value 0) → sub-period ignored (r = 0);
 *  - value appearing on a zero/negative base (e.g. trading on bonus credit only) →
 *    sub-period not measurable → ESTIMATED;
 *  - loss beyond 100 % → index floored at 0 (a TWR cannot recover from a total loss).
 */
export function timeWeightedReturn(points: TwrPoint[]): TwrResult {
  const sorted = mergeSameInstant([...points].sort((a, b) => a.at.getTime() - b.at.getTime()));
  if (sorted.length < 2) {
    return {
      rate: missing('TWR_NOT_ENOUGH_POINTS', 'At least two valuation points are needed for a time-weighted return.'),
      index: sorted.map((p) => ({ at: p.at, index: ONE })),
      subPeriods: 0,
    };
  }

  let quality: Quality = mergeQuality(...sorted.map((p) => p.quality ?? OK));
  let index = ONE;
  const out: Array<{ at: Date; index: Dec }> = [{ at: sorted[0]!.at, index }];
  let subPeriods = 0;

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    const base = prev.valueBefore.plus(prev.flow);
    if (base.isZero()) {
      if (!cur.valueBefore.isZero()) {
        quality = mergeQuality(
          quality,
          qualityIssue('TWR_ZERO_BASE', 'ESTIMATED', 'Value changed while no own capital was invested (e.g. bonus-only trading): that sub-period is excluded from the TWR.'),
        );
      }
    } else if (base.lessThan(0)) {
      quality = mergeQuality(
        quality,
        qualityIssue('TWR_NEGATIVE_BASE', 'ESTIMATED', 'Own capital was negative during a sub-period: it is excluded from the TWR.'),
      );
    } else {
      const growth = maxDec(cur.valueBefore.div(base), ZERO);
      if (cur.valueBefore.lessThan(0)) {
        quality = mergeQuality(
          quality,
          qualityIssue('TWR_TOTAL_LOSS', 'OK', 'A loss exceeded 100 % of own capital in a sub-period; the index is floored at zero.'),
        );
      }
      index = index.times(growth);
      subPeriods++;
    }
    out.push({ at: cur.at, index });
  }

  return { rate: { value: index.minus(ONE), quality }, index: out, subPeriods };
}

function mergeSameInstant(points: TwrPoint[]): TwrPoint[] {
  const out: TwrPoint[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && last.at.getTime() === p.at.getTime()) {
      // Same instant: keep the first valuation, accumulate flows.
      out[out.length - 1] = {
        at: last.at,
        valueBefore: last.valueBefore,
        flow: last.flow.plus(p.flow),
        quality: mergeQuality(last.quality, p.quality),
      };
    } else {
      out.push(p);
    }
  }
  return out;
}
