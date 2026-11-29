import { type Dec, ONE, dec } from '../core/decimal';
import { type LocalDate, diffDays } from '../core/dates';
import { EngineError } from '../core/errors';
import { type Quality, type Valued, OK, mergeQuality, qualityIssue } from '../core/quality';

/** 1 `base` = `rate` `quote` on `date` (ECB convention: 1 EUR = 1.08 USD). */
export interface FxRate {
  date: LocalDate;
  base: string;
  quote: string;
  rate: Dec;
}

export interface FxRateResult {
  /** Multiply an amount in `from` by this rate to get `to`. */
  rate: Dec;
  /** Oldest observation date used (relevant for staleness), null for identity. */
  asOf: LocalDate | null;
}

export interface FxTableOptions {
  /** Observations older than this many days are flagged STALE. Default 7 (covers weekends/holidays). */
  staleAfterDays?: number;
  /** Currencies tried as a bridge for cross rates, in order. Default ['EUR', 'USD']. */
  pivots?: string[];
  /** Stablecoins pegged 1:1 to a reference currency. Default {@link DEFAULT_PEGS}. */
  pegs?: Record<string, string>;
}

/** 1 USDT = 1 USD and 1 USDC = 1 USD by peg (the small real deviation is ignored). */
export const DEFAULT_PEGS: Readonly<Record<string, string>> = { USDT: 'USD', USDC: 'USD' };

interface Observation {
  date: LocalDate;
  rate: Dec;
}

/**
 * Historical FX lookup.
 * - Uses the latest observation ON OR BEFORE the requested date (never a future rate).
 * - Supports direct, inverse and cross (via pivot) rates.
 * - Returns MISSING (null) instead of guessing when no observation exists.
 */
export class FxTable {
  private readonly series = new Map<string, Observation[]>();
  private readonly staleAfterDays: number;
  private readonly pivots: string[];
  private readonly pegs: Readonly<Record<string, string>>;

  constructor(rates: Iterable<FxRate> = [], options: FxTableOptions = {}) {
    this.staleAfterDays = options.staleAfterDays ?? 7;
    this.pivots = options.pivots ?? ['EUR', 'USD'];
    this.pegs = options.pegs ?? DEFAULT_PEGS;
    for (const r of rates) this.addRate(r);
  }

  addRate(r: FxRate): void {
    if (r.base === r.quote) return;
    const rate = dec(r.rate);
    if (!rate.greaterThan(0)) {
      throw new EngineError('INVALID_FX_RATE', `FX rate must be positive: ${r.base}/${r.quote} on ${r.date}`);
    }
    const key = `${r.base}/${r.quote}`;
    const list = this.series.get(key) ?? [];
    const idx = lowerBound(list, r.date);
    if (list[idx]?.date === r.date) list[idx] = { date: r.date, rate };
    else list.splice(idx, 0, { date: r.date, rate });
    this.series.set(key, list);
  }

  /** Rate to convert 1 unit of `from` into `to` on `date`. */
  getRate(from: string, to: string, date: LocalDate): Valued<FxRateResult> {
    if (from === to) return { value: { rate: ONE, asOf: null }, quality: OK };

    const direct = this.lookupPair(from, to, date);
    if (direct) return this.withStaleness(direct, from, to, date);

    for (const pivot of this.pivots) {
      if (pivot === from || pivot === to) continue;
      const a = this.lookupPair(from, pivot, date);
      const b = this.lookupPair(pivot, to, date);
      if (a && b) {
        const asOf = a.asOf! < b.asOf! ? a.asOf : b.asOf;
        return this.withStaleness({ rate: a.rate.times(b.rate), asOf }, from, to, date);
      }
    }
    // Pegged currencies: USDT → USD = 1, then the rest of the path is the reference currency's own.
    const anchorFrom = this.anchor(from);
    const anchorTo = this.anchor(to);
    if (anchorFrom === anchorTo) return { value: { rate: ONE, asOf: null }, quality: OK };
    if (anchorFrom !== from) return this.getRate(anchorFrom, to, date);
    if (anchorTo !== to) return this.getRate(from, anchorTo, date);
    return {
      value: null,
      quality: qualityIssue('FX_MISSING', 'MISSING', `No ${from}→${to} exchange rate on or before ${date}`, {
        from,
        to,
        date,
      }),
    };
  }

  /** Convert `amount` from one currency to another on `date`. */
  convert(amount: Dec, from: string, to: string, date: LocalDate): Valued<Dec> {
    const r = this.getRate(from, to, date);
    if (r.value === null) return { value: null, quality: r.quality };
    return { value: amount.times(r.value.rate), quality: r.quality };
  }

  /** The currency a pegged currency is worth (itself when not pegged). */
  private anchor(currency: string): string {
    return this.pegs[currency] ?? currency;
  }

  /** Direct or inverse observation for a pair, without staleness evaluation. */
  private lookupPair(from: string, to: string, date: LocalDate): FxRateResult | null {
    const direct = this.latestOnOrBefore(`${from}/${to}`, date);
    const inverse = this.latestOnOrBefore(`${to}/${from}`, date);
    // Prefer the most recent observation if both directions exist.
    if (direct && (!inverse || direct.date >= inverse.date)) return { rate: direct.rate, asOf: direct.date };
    if (inverse) return { rate: ONE.div(inverse.rate), asOf: inverse.date };
    return null;
  }

  private latestOnOrBefore(key: string, date: LocalDate): Observation | null {
    const list = this.series.get(key);
    if (!list || list.length === 0) return null;
    const idx = upperBound(list, date) - 1;
    return idx >= 0 ? list[idx]! : null;
  }

  private withStaleness(result: FxRateResult, from: string, to: string, date: LocalDate): Valued<FxRateResult> {
    let quality: Quality = OK;
    if (result.asOf) {
      const age = diffDays(result.asOf, date);
      if (age > this.staleAfterDays) {
        quality = mergeQuality(
          quality,
          qualityIssue('FX_STALE', 'STALE', `${from}→${to} rate from ${result.asOf} used for ${date} (${age} days old)`, {
            from,
            to,
            date,
            asOf: result.asOf,
            ageDays: age,
          }),
        );
      }
    }
    return { value: result, quality };
  }
}

/** First index whose date is >= target. */
function lowerBound(list: Observation[], target: LocalDate): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid]!.date < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index whose date is > target. */
function upperBound(list: Observation[], target: LocalDate): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid]!.date <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
