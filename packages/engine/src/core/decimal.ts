import DecimalJs from 'decimal.js';
import { EngineError } from './errors';

/**
 * Isolated Decimal constructor used for ALL money, quantity, price and rate math.
 *
 * - precision 40 significant digits: intermediate results (weighted average cost,
 *   FX cross rates, TWR chain-linking) never lose meaningful precision.
 * - Rounding only happens when explicitly requested, using ROUND_HALF_UP
 *   (half away from zero), which matches Excel and bank statements.
 * - A clone is used so global decimal.js configuration elsewhere can never change
 *   our results.
 */
export const Decimal = DecimalJs.clone({
  precision: 40,
  rounding: DecimalJs.ROUND_HALF_UP,
  toExpNeg: -40,
  toExpPos: 40,
});

export type Dec = DecimalJs;
export type DecimalInput = Dec | string | number | bigint;

export const ZERO: Dec = new Decimal(0);
export const ONE: Dec = new Decimal(1);
export const HUNDRED: Dec = new Decimal(100);

/** Create a Decimal from a string (preferred), integer/finite number, bigint or Decimal. */
export function dec(value: DecimalInput): Dec {
  if (value instanceof Decimal) return value;
  if (DecimalJs.isDecimal(value)) {
    // Re-wrap instances created by another decimal.js constructor so that our
    // precision/rounding configuration applies to every subsequent operation.
    return new Decimal((value as Dec).toString());
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new EngineError('INVALID_NUMBER', `Non-finite number cannot be used as a decimal: ${value}`);
    }
    return new Decimal(value);
  }
  if (typeof value === 'bigint') return new Decimal(value.toString());
  const trimmed = value.trim();
  if (trimmed === '' || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(trimmed)) {
    throw new EngineError('INVALID_DECIMAL', `Invalid decimal string: "${value}"`);
  }
  return new Decimal(trimmed);
}

/** Like dec() but returns null for null/undefined. */
export function decOrNull(value: DecimalInput | null | undefined): Dec | null {
  return value === null || value === undefined ? null : dec(value);
}

export function sum(values: Iterable<Dec>): Dec {
  let total = ZERO;
  for (const v of values) total = total.plus(v);
  return total;
}

export function sumBy<T>(items: Iterable<T>, pick: (item: T) => Dec): Dec {
  let total = ZERO;
  for (const item of items) total = total.plus(pick(item));
  return total;
}

export function maxDec(a: Dec, b: Dec): Dec {
  return a.greaterThanOrEqualTo(b) ? a : b;
}

export function minDec(a: Dec, b: Dec): Dec {
  return a.lessThanOrEqualTo(b) ? a : b;
}

/** a / b, or null when b is zero (callers must decide what "undefined" means). */
export function safeDiv(a: Dec, b: Dec): Dec | null {
  return b.isZero() ? null : a.div(b);
}

/** Round to `dp` decimal places, half away from zero (Excel-compatible). */
export function round(value: Dec, dp = 2): Dec {
  return value.toDecimalPlaces(dp, DecimalJs.ROUND_HALF_UP);
}

/** Fixed-point string with `dp` decimals, half away from zero. Never uses exponent notation. */
export function toFixed(value: Dec, dp = 2): string {
  return value.toFixed(dp, DecimalJs.ROUND_HALF_UP);
}

/** Canonical string for storage/transport: full precision, no exponent, no trailing zeros. */
export function toPlain(value: Dec): string {
  // toFixed() without arguments returns the full value in normal notation.
  const s = value.toFixed();
  return s === '-0' ? '0' : s;
}

/** Equality on value (2.50 equals 2.5). */
export function eq(a: Dec, b: Dec): boolean {
  return a.equals(b);
}

export function sign(value: Dec): -1 | 0 | 1 {
  if (value.isZero()) return 0;
  return value.lessThan(0) ? -1 : 1;
}

export interface ParseDecimalOptions {
  /** Decimal separator of the source. 'auto' infers it (see below). Default 'auto'. */
  decimalSeparator?: ',' | '.' | 'auto';
}

/**
 * Parse human/locale formatted numbers found in bank exports, broker statements
 * and spreadsheets: "1 234,56 €", "1,234.56", "1.234,56", "-12,5", "(12.50)",
 * "+3.2%", "−7" (unicode minus), non-breaking/thin spaces.
 *
 * 'auto' rules: if both "," and "." appear, the last one is the decimal separator.
 * A single kind of separator appearing more than once is a thousands separator.
 * A single "," is treated as decimal (European convention) unless followed by
 * exactly three digits AND the caller passed decimalSeparator '.', which is why
 * importers should always pass an explicit separator from their profile.
 *
 * Returns null for empty/blank input. Throws EngineError for unparsable input.
 */
export function parseDecimal(input: string, options: ParseDecimalOptions = {}): Dec | null {
  const sepOption = options.decimalSeparator ?? 'auto';
  let s = input
    .replace(/[    \s]/g, '') // spaces incl. NBSP / thin spaces
    .replace(/[−‒–]/g, '-') // unicode minus / dashes
    .replace(/[€$£¥%]|EUR|USD|GBP|CHF/gi, '');
  if (s === '' || s === '-' || s === '+') return null;

  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith('-')) {
    // trailing minus, e.g. "123.45-"
    negative = !negative;
    s = s.slice(0, -1);
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let decimalSep: ',' | '.' | null;
  if (sepOption !== 'auto') {
    decimalSep = sepOption;
  } else if (lastComma >= 0 && lastDot >= 0) {
    decimalSep = lastComma > lastDot ? ',' : '.';
  } else if (lastComma >= 0) {
    decimalSep = s.indexOf(',') !== lastComma ? null : ',';
  } else if (lastDot >= 0) {
    decimalSep = s.indexOf('.') !== lastDot ? null : '.';
  } else {
    decimalSep = null;
  }

  let normalized: string;
  let integerPart: string;
  if (decimalSep === null) {
    integerPart = s;
    normalized = s.replace(/[.,']/g, '');
  } else {
    const decimalPos = s.lastIndexOf(decimalSep);
    const otherSep = decimalSep === ',' ? '.' : ',';
    if (decimalPos >= 0 && s.indexOf(otherSep, decimalPos) > decimalPos) {
      // e.g. "1.234,56" parsed with decimalSeparator '.' — the format contradicts the input.
      throw new EngineError('INVALID_DECIMAL', `Separator mismatch in number: "${input}"`);
    }
    integerPart = decimalPos >= 0 ? s.slice(0, decimalPos) : s;
    const thousands = decimalSep === ',' ? /[.']/g : /[,']/g;
    normalized = s.replace(thousands, '');
    if (decimalSep === ',') normalized = normalized.replace(',', '.');
  }
  // Thousands separators must group exactly three digits ("1,5" is not "15").
  if (/[.,']/.test(integerPart) && !/^\d{1,3}([.,']\d{3})+$/.test(integerPart)) {
    throw new EngineError('INVALID_DECIMAL', `Invalid digit grouping in number: "${input}"`);
  }

  if (!/^(\d+\.?\d*|\.\d+)$/.test(normalized)) {
    throw new EngineError('INVALID_DECIMAL', `Cannot parse number: "${input}"`);
  }
  const value = new Decimal(normalized);
  return negative ? value.negated() : value;
}
