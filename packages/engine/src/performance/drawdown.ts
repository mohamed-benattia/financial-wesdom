import type { Dec } from '../core/decimal';

export interface SeriesPoint {
  at: Date;
  value: Dec;
}

export interface DrawdownEpisode {
  peak: SeriesPoint;
  trough: SeriesPoint;
  /** First point after the trough that regains the peak value, or null if not yet recovered. */
  recovery: SeriesPoint | null;
  /** peak − trough (in the series' unit). */
  depth: Dec;
  /** (peak − trough) / peak; null when the peak is not positive (e.g. cumulative P&L ≤ 0). */
  depthPct: Dec | null;
}

export interface CurrentDrawdown {
  peak: SeriesPoint;
  trough: SeriesPoint;
  last: SeriesPoint;
  depth: Dec;
  depthPct: Dec | null;
  /** Share of the drop from peak to trough that has been regained: (last − trough)/(peak − trough). */
  recoveredFraction: Dec | null;
}

export interface DrawdownResult {
  /** All-time high of the series. */
  peak: SeriesPoint | null;
  /** Deepest drawdown according to the chosen measure. */
  max: DrawdownEpisode | null;
  /** Drawdown in progress at the end of the series (null if at a new high). */
  current: CurrentDrawdown | null;
}

/**
 * Drawdown analysis of a series.
 *
 * IMPORTANT: apply it to a cash-flow-neutral series — the TWR index (measure 'RELATIVE')
 * or the cumulative net P&L (measure 'ABSOLUTE'). Applied to raw equity, a withdrawal
 * would look like a loss and a deposit would hide one.
 */
export function drawdown(series: SeriesPoint[], measure: 'RELATIVE' | 'ABSOLUTE'): DrawdownResult {
  const points = [...series].sort((a, b) => a.at.getTime() - b.at.getTime());
  if (points.length === 0) return { peak: null, max: null, current: null };

  let peak = points[0]!;
  let troughSincePeak = points[0]!;
  let allTimeHigh = points[0]!;
  let max: DrawdownEpisode | null = null;
  let maxIndex = -1;

  const better = (a: DrawdownEpisode, b: DrawdownEpisode | null): boolean => {
    if (!b) return true;
    if (measure === 'ABSOLUTE') return a.depth.greaterThan(b.depth);
    if (a.depthPct && b.depthPct) return a.depthPct.greaterThan(b.depthPct);
    return a.depthPct !== null && b.depthPct === null;
  };

  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (p.value.greaterThan(allTimeHigh.value)) allTimeHigh = p;
    if (p.value.greaterThanOrEqualTo(peak.value)) {
      peak = p;
      troughSincePeak = p;
      continue;
    }
    if (p.value.lessThan(troughSincePeak.value)) troughSincePeak = p;
    const depth = peak.value.minus(troughSincePeak.value);
    const depthPct = peak.value.greaterThan(0) ? depth.div(peak.value) : null;
    const candidate: DrawdownEpisode = { peak, trough: troughSincePeak, recovery: null, depth, depthPct };
    if (better(candidate, max)) {
      max = candidate;
      maxIndex = points.indexOf(troughSincePeak);
    }
  }

  if (max && maxIndex >= 0) {
    for (let j = maxIndex + 1; j < points.length; j++) {
      if (points[j]!.value.greaterThanOrEqualTo(max.peak.value)) {
        max.recovery = points[j]!;
        break;
      }
    }
  }

  const last = points[points.length - 1]!;
  let current: CurrentDrawdown | null = null;
  if (last.value.lessThan(peak.value)) {
    const depth = peak.value.minus(last.value);
    const drop = peak.value.minus(troughSincePeak.value);
    current = {
      peak,
      trough: troughSincePeak,
      last,
      depth,
      depthPct: peak.value.greaterThan(0) ? depth.div(peak.value) : null,
      recoveredFraction: drop.isZero() ? null : last.value.minus(troughSincePeak.value).div(drop),
    };
  }

  return { peak: allTimeHigh, max, current };
}
