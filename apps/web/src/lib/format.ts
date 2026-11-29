/**
 * Display formatting. Values arrive as exact decimal STRINGS from the server and are
 * formatted with Intl.NumberFormat's string input (no float conversion anywhere).
 */
export interface FormatOptions {
  locale: string;
  currency?: string;
  /** Show + for positive values (P&L, deltas). */
  signed?: boolean;
  /** Compact notation: 12,9 k€ */
  compact?: boolean;
  decimals?: number;
}

type NumericInput = string | number | null | undefined;

const cache = new Map<string, Intl.NumberFormat>();
function formatter(key: string, locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, options);
    cache.set(key, f);
  }
  return f;
}

/** Intl accepts decimal strings exactly ("1234.5678"); the cast documents that intent. */
const asIntlInput = (v: string | number) => v as unknown as number;

export function formatMoney(value: NumericInput, o: FormatOptions & { currency: string }): string {
  if (value === null || value === undefined || value === '') return '—';
  const decimals = o.decimals ?? 2;
  const options: Intl.NumberFormatOptions = {
    style: 'currency',
    currency: /^[A-Z]{3}$/.test(o.currency) ? o.currency : 'EUR',
    signDisplay: o.signed ? 'exceptZero' : 'auto',
    ...(o.compact ? { notation: 'compact', maximumFractionDigits: 1 } : { minimumFractionDigits: decimals, maximumFractionDigits: decimals }),
  };
  const text = formatter(`m|${o.locale}|${JSON.stringify(options)}`, o.locale, options).format(asIntlInput(value));
  // Non-ISO "currencies" (e.g. USDT) are shown with their code.
  return /^[A-Z]{3}$/.test(o.currency) ? text : text.replace(/€|EUR/, o.currency);
}

export function formatNumber(value: NumericInput, o: { locale: string; decimals?: number; signed?: boolean; maxDecimals?: number }): string {
  if (value === null || value === undefined || value === '') return '—';
  const options: Intl.NumberFormatOptions = {
    minimumFractionDigits: o.decimals ?? 0,
    maximumFractionDigits: o.maxDecimals ?? o.decimals ?? 8,
    signDisplay: o.signed ? 'exceptZero' : 'auto',
  };
  return formatter(`n|${o.locale}|${JSON.stringify(options)}`, o.locale, options).format(asIntlInput(value));
}

/** value is a ratio ("0.2143" → 21,43 %). */
export function formatPercent(value: NumericInput, o: { locale: string; decimals?: number; signed?: boolean }): string {
  if (value === null || value === undefined || value === '') return '—';
  const d = o.decimals ?? 1;
  const options: Intl.NumberFormatOptions = { style: 'percent', minimumFractionDigits: d, maximumFractionDigits: d, signDisplay: o.signed ? 'exceptZero' : 'auto' };
  return formatter(`p|${o.locale}|${JSON.stringify(options)}`, o.locale, options).format(asIntlInput(value));
}

export function formatDate(value: string | Date | null | undefined, o: { locale: string; timeZone?: string; withTime?: boolean; short?: boolean }): string {
  if (!value) return '—';
  const d = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : new Date(value);
  const options: Intl.DateTimeFormatOptions = {
    timeZone: typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? 'UTC' : (o.timeZone ?? 'Europe/Paris'),
    day: '2-digit',
    month: o.short ? 'short' : '2-digit',
    year: o.short ? undefined : 'numeric',
    ...(o.withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  };
  return new Intl.DateTimeFormat(o.locale, options).format(d);
}

export function formatMonth(key: string, locale: string): string {
  const [y, m] = key.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y!, m! - 1, 15)));
}

/** -1 / 0 / 1 from a decimal string without converting it to a float. */
export function signOf(value: NumericInput): -1 | 0 | 1 {
  if (value === null || value === undefined || value === '') return 0;
  const s = String(value).trim();
  if (/^-?0*(\.0*)?$/.test(s) || /^-?0+(\.0+)?$/.test(s)) return 0;
  return s.startsWith('-') ? -1 : 1;
}

/** Charts need numbers: convert at the presentation edge only. */
export function toChartNumber(value: NumericInput): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
