import { type Dec, dec } from '../src/core/decimal';

export const d = (v: string | number): Dec => dec(v);

/** Instant from an ISO string; bare dates are interpreted as UTC midnight. */
export const at = (iso: string): Date => new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);

let counter = 0;
export const id = (prefix = 'tx'): string => `${prefix}-${String(++counter).padStart(5, '0')}`;

/** Standard category ids used across tests. */
export const CAT = {
  opening: 'cat-opening',
  external: 'cat-external',
  salary: 'cat-salary',
  airbnb: 'cat-airbnb',
  rent: 'cat-rent',
  groceries: 'cat-groceries',
  tradingPnl: 'cat-trading-pnl',
  commission: 'cat-commission',
  swap: 'cat-swap',
  bonus: 'cat-bonus',
  dividends: 'cat-dividends',
  interest: 'cat-interest',
  fees: 'cat-fees',
  employer: 'cat-abondement',
  adjustment: 'cat-adjustment',
  withholding: 'cat-withholding',
} as const;

/** Assert two decimals are equal with a readable failure message. */
export function expectDec(actual: Dec | null | undefined, expected: string | number | Dec): void {
  if (actual === null || actual === undefined) {
    throw new Error(`Expected ${expected} but got ${String(actual)}`);
  }
  if (!actual.equals(dec(expected))) {
    throw new Error(`Expected ${dec(expected).toFixed()} but got ${actual.toFixed()}`);
  }
}

/** Assert |actual − expected| <= tolerance. */
export function expectClose(
  actual: Dec | null | undefined,
  expected: string | number | Dec,
  tolerance = '0.0000001',
): void {
  if (actual === null || actual === undefined) throw new Error(`Expected ≈${expected} but got ${String(actual)}`);
  const diff = actual.minus(dec(expected)).abs();
  if (diff.greaterThan(dec(tolerance))) {
    throw new Error(`Expected ≈${dec(expected).toFixed()} (±${tolerance}) but got ${actual.toFixed()}`);
  }
}
