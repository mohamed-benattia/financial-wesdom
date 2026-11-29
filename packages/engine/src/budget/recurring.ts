import type { Dec } from '../core/decimal';
import { type LocalDate, addDays, addMonthsClamped, daysInMonth, formatLocalDate, isLocalDate, isoWeekday, parseLocalDate } from '../core/dates';
import { EngineError } from '../core/errors';

export type Frequency = 'WEEKLY' | 'MONTHLY' | 'YEARLY';

export interface RecurringRule {
  id: string;
  name: string;
  kind: 'EXPENSE' | 'INCOME' | 'TRANSFER';
  amount: Dec;
  currency: string;
  accountId: string;
  categoryId?: string | null;
  /** TRANSFER rules: destination account. */
  toAccountId?: string | null;
  frequency: Frequency;
  /** Every N periods. Default 1. */
  interval?: number;
  /** MONTHLY/YEARLY: day of month 1–31 (clamped to month length). Default: day of startDate. */
  dayOfMonth?: number | null;
  /** YEARLY: month 1–12. Default: month of startDate. */
  monthOfYear?: number | null;
  /** WEEKLY: ISO weekday 1 (Mon) – 7 (Sun). Default: weekday of startDate. */
  weekday?: number | null;
  startDate: LocalDate;
  endDate?: LocalDate | null;
  active: boolean;
}

/** Occurrence dates of a rule within [from, to] (inclusive). Deterministic, no side effects. */
export function validateRule(rule: RecurringRule): void {
  const bad = (field: string) => {
    throw new EngineError('INVALID_RULE', `Recurring rule ${rule.id}: invalid ${field}`);
  };
  const interval = rule.interval ?? 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 120) bad('interval');
  if (rule.weekday != null && (!Number.isInteger(rule.weekday) || rule.weekday < 1 || rule.weekday > 7)) bad('weekday (1 = Monday … 7 = Sunday)');
  if (rule.dayOfMonth != null && (!Number.isInteger(rule.dayOfMonth) || rule.dayOfMonth < 1 || rule.dayOfMonth > 31)) bad('day of month (1–31)');
  if (rule.monthOfYear != null && (!Number.isInteger(rule.monthOfYear) || rule.monthOfYear < 1 || rule.monthOfYear > 12)) bad('month (1–12)');
  if (!isLocalDate(rule.startDate)) bad('start date');
  if (rule.endDate != null && (!isLocalDate(rule.endDate) || rule.endDate < rule.startDate)) bad('end date');
}

export function occurrences(rule: RecurringRule, from: LocalDate, to: LocalDate): LocalDate[] {
  validateRule(rule);
  if (!rule.active) return [];
  const interval = rule.interval ?? 1;
  const last = rule.endDate && rule.endDate < to ? rule.endDate : to;
  const out: LocalDate[] = [];
  const push = (d: LocalDate) => {
    if (d >= from && d <= last && d >= rule.startDate) out.push(d);
  };
  const start = parseLocalDate(rule.startDate);

  if (rule.frequency === 'WEEKLY') {
    const weekday = rule.weekday ?? isoWeekday(rule.startDate);
    let d = rule.startDate;
    while (isoWeekday(d) !== weekday) d = addDays(d, 1);
    for (; d <= last; d = addDays(d, 7 * interval)) push(d);
    return out;
  }

  if (rule.frequency === 'MONTHLY') {
    const dom = rule.dayOfMonth ?? start.day;
    for (let k = 0; ; k += interval) {
      const anchor = addMonthsClamped(`${rule.startDate.slice(0, 7)}-01`, k);
      const { year, month } = parseLocalDate(anchor);
      const d = formatLocalDate(year, month, Math.min(dom, daysInMonth(year, month)));
      if (d > last) break;
      push(d);
    }
    return out;
  }

  // YEARLY
  const month = rule.monthOfYear ?? start.month;
  const dom = rule.dayOfMonth ?? start.day;
  for (let year = start.year; ; year += interval) {
    const d = formatLocalDate(year, month, Math.min(dom, daysInMonth(year, month)));
    if (d > last) break;
    push(d);
  }
  return out;
}

export type ForecastStatus = 'CONFIRMED' | 'SKIPPED' | 'DUE' | 'UPCOMING';

export interface Confirmation {
  ruleId: string;
  occurrenceDate: LocalDate;
  transactionId?: string | null;
  skipped?: boolean;
}

export interface ForecastItem {
  ruleId: string;
  name: string;
  kind: RecurringRule['kind'];
  date: LocalDate;
  amount: Dec;
  currency: string;
  accountId: string;
  categoryId: string | null;
  toAccountId: string | null;
  /** CONFIRMED/SKIPPED: handled. DUE: date passed, not confirmed. UPCOMING: future. */
  status: ForecastStatus;
  transactionId: string | null;
}

/**
 * Forecast of recurring items. Occurrences only become actual money once you confirm
 * them (a real transaction linked to rule + date). DUE items are reminders, never actuals.
 */
export function forecastRecurring(rules: RecurringRule[], confirmations: Confirmation[], from: LocalDate, to: LocalDate, today: LocalDate): ForecastItem[] {
  const handled = new Map(confirmations.map((c) => [`${c.ruleId}|${c.occurrenceDate}`, c]));
  const items: ForecastItem[] = [];
  for (const rule of rules) {
    for (const date of occurrences(rule, from, to)) {
      const c = handled.get(`${rule.id}|${date}`);
      items.push({
        ruleId: rule.id,
        name: rule.name,
        kind: rule.kind,
        date,
        amount: rule.amount,
        currency: rule.currency,
        accountId: rule.accountId,
        categoryId: rule.categoryId ?? null,
        toAccountId: rule.toAccountId ?? null,
        status: c ? (c.skipped ? 'SKIPPED' : 'CONFIRMED') : date <= today ? 'DUE' : 'UPCOMING',
        transactionId: c?.transactionId ?? null,
      });
    }
  }
  return items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.name.localeCompare(b.name)));
}
