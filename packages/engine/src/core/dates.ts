import { EngineError } from './errors';

/**
 * Calendar dates are ISO strings 'YYYY-MM-DD' (no time, no zone).
 * Instants are JS Date objects (UTC internally).
 * Month keys are 'YYYY-MM'.
 *
 * Bucketing an instant into a calendar day/month ALWAYS requires an explicit IANA
 * time zone so results never depend on the server's local zone.
 */
export type LocalDate = string;
export type MonthKey = string;

const LOCAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_KEY_RE = /^(\d{4})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function isLocalDate(value: string): boolean {
  const m = LOCAL_DATE_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

export function assertLocalDate(value: string): LocalDate {
  if (!isLocalDate(value)) throw new EngineError('INVALID_DATE', `Invalid calendar date: "${value}"`);
  return value;
}

export function parseLocalDate(value: LocalDate): { year: number; month: number; day: number } {
  assertLocalDate(value);
  return { year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)), day: Number(value.slice(8, 10)) };
}

export function formatLocalDate(year: number, month: number, day: number): LocalDate {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
}

/** Days since 1970-01-01 for a calendar date (proleptic Gregorian, zone-free). */
export function epochDay(date: LocalDate): number {
  const { year, month, day } = parseLocalDate(date);
  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

export function fromEpochDay(days: number): LocalDate {
  const d = new Date(days * MS_PER_DAY);
  return formatLocalDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function addDays(date: LocalDate, days: number): LocalDate {
  return fromEpochDay(epochDay(date) + days);
}

/** b − a in whole days. */
export function diffDays(a: LocalDate, b: LocalDate): number {
  return epochDay(b) - epochDay(a);
}

/** Add months, clamping the day to the target month's length (Jan 31 + 1 month = Feb 28/29). */
export function addMonthsClamped(date: LocalDate, months: number): LocalDate {
  const { year, month, day } = parseLocalDate(date);
  const index = year * 12 + (month - 1) + months;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return formatLocalDate(y, m, Math.min(day, daysInMonth(y, m)));
}

export function compareLocalDate(a: LocalDate, b: LocalDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function minLocalDate(a: LocalDate, b: LocalDate): LocalDate {
  return a <= b ? a : b;
}

export function maxLocalDate(a: LocalDate, b: LocalDate): LocalDate {
  return a >= b ? a : b;
}

export function isMonthKey(value: string): boolean {
  const m = MONTH_KEY_RE.exec(value);
  return !!m && Number(m[2]) >= 1 && Number(m[2]) <= 12;
}

export function assertMonthKey(value: string): MonthKey {
  if (!isMonthKey(value)) throw new EngineError('INVALID_MONTH', `Invalid month key: "${value}"`);
  return value;
}

export function monthKeyOf(date: LocalDate): MonthKey {
  assertLocalDate(date);
  return date.slice(0, 7);
}

export function monthStart(key: MonthKey): LocalDate {
  assertMonthKey(key);
  return `${key}-01`;
}

export function monthEnd(key: MonthKey): LocalDate {
  assertMonthKey(key);
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(5, 7));
  return formatLocalDate(y, m, daysInMonth(y, m));
}

export function addMonthsToKey(key: MonthKey, months: number): MonthKey {
  return monthKeyOf(addMonthsClamped(monthStart(key), months));
}

/** Inclusive list of month keys from `from` to `to`. */
export function monthRange(from: MonthKey, to: MonthKey): MonthKey[] {
  const out: MonthKey[] = [];
  let k = assertMonthKey(from);
  assertMonthKey(to);
  while (k <= to) {
    out.push(k);
    k = addMonthsToKey(k, 1);
  }
  return out;
}

/**
 * Whole calendar months from `from` to `to` using the same convention as the
 * original workbook: (Y2 − Y1) × 12 + (M2 − M1). Can be negative.
 */
export function calendarMonthsBetween(from: LocalDate, to: LocalDate): number {
  const a = parseLocalDate(from);
  const b = parseLocalDate(to);
  return (b.year - a.year) * 12 + (b.month - a.month);
}

/** ISO-8601 week key 'YYYY-Www' (weeks start Monday; week 1 contains the first Thursday). */
export function isoWeekKey(date: LocalDate): string {
  const days = epochDay(date);
  const weekday = isoWeekday(date); // 1..7
  const thursday = days - weekday + 4;
  const thursdayDate = new Date(thursday * MS_PER_DAY);
  const year = thursdayDate.getUTCFullYear();
  const jan1 = Math.floor(Date.UTC(year, 0, 1) / MS_PER_DAY);
  const week = Math.floor((thursday - jan1) / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** ISO weekday: Monday = 1 … Sunday = 7. */
export function isoWeekday(date: LocalDate): number {
  const dow = new Date(epochDay(date) * MS_PER_DAY).getUTCDay(); // 0 = Sunday
  return dow === 0 ? 7 : dow;
}

// ---------------------------------------------------------------------------
// Instants ↔ calendar in an explicit time zone
// ---------------------------------------------------------------------------

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      throw new EngineError('INVALID_TIMEZONE', `Unknown time zone: "${timeZone}"`);
    }
    formatterCache.set(timeZone, f);
  }
  return f;
}

export interface ZonedParts {
  date: LocalDate;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function zonedParts(instant: Date, timeZone: string): ZonedParts {
  if (Number.isNaN(instant.getTime())) throw new EngineError('INVALID_INSTANT', 'Invalid Date instance');
  const parts = partsFormatter(timeZone).formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes): number => {
    const p = parts.find((x) => x.type === type);
    if (!p) throw new EngineError('INVALID_INSTANT', `Missing ${type} part`);
    return Number(p.value);
  };
  const year = get('year');
  const month = get('month');
  const day = get('day');
  return {
    date: formatLocalDate(year, month, day),
    year,
    month,
    day,
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

/** Calendar date of an instant in the given IANA time zone. */
export function localDateOf(instant: Date, timeZone: string): LocalDate {
  return zonedParts(instant, timeZone).date;
}

export function localHourOf(instant: Date, timeZone: string): number {
  return zonedParts(instant, timeZone).hour;
}

/** Offset (ms) of `timeZone` from UTC at `instant` (e.g. +3_600_000 for Paris in winter). */
export function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  const p = zonedParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * Convert a wall-clock time in `timeZone` to an instant. Used by importers whose
 * statements are expressed in broker *server* time (e.g. "Etc/GMT-2" or "Europe/Athens").
 * Ambiguous wall times (the repeated hour when DST ends) resolve to the EARLIER instant;
 * non-existent wall times (the skipped hour when DST starts) resolve using the offset
 * in force just before the gap.
 */
export function instantFromZoned(
  date: LocalDate,
  time: { hour: number; minute: number; second?: number; millisecond?: number },
  timeZone: string,
): Date {
  const { year, month, day } = parseLocalDate(date);
  const wallAsUtc = Date.UTC(year, month - 1, day, time.hour, time.minute, time.second ?? 0, time.millisecond ?? 0);
  const wallSeconds = Math.floor(wallAsUtc / 1000) * 1000;
  // Offsets in force a few hours either side cover every DST transition.
  const offsets = new Set([
    timeZoneOffsetMs(new Date(wallAsUtc - 6 * 3_600_000), timeZone),
    timeZoneOffsetMs(new Date(wallAsUtc), timeZone),
    timeZoneOffsetMs(new Date(wallAsUtc + 6 * 3_600_000), timeZone),
  ]);
  const matches = [...offsets]
    .map((o) => wallAsUtc - o)
    .filter((candidate) => {
      const p = zonedParts(new Date(candidate), timeZone);
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) === wallSeconds;
    })
    .sort((a, b) => a - b);
  if (matches.length > 0) return new Date(matches[0]!);
  // Non-existent local time (spring-forward gap): use the offset before the transition.
  return new Date(wallAsUtc - timeZoneOffsetMs(new Date(wallAsUtc - 6 * 3_600_000), timeZone));
}

/** Start of the calendar day `date` in `timeZone`, as an instant. */
export function startOfLocalDay(date: LocalDate, timeZone: string): Date {
  return instantFromZoned(date, { hour: 0, minute: 0 }, timeZone);
}

/** Exclusive end of the calendar day (= start of next day) in `timeZone`. */
export function endOfLocalDayExclusive(date: LocalDate, timeZone: string): Date {
  return startOfLocalDay(addDays(date, 1), timeZone);
}

/** Instant range [start, end) covering a month in `timeZone`. */
export function monthInstantRange(key: MonthKey, timeZone: string): { start: Date; end: Date } {
  return {
    start: startOfLocalDay(monthStart(key), timeZone),
    end: startOfLocalDay(monthStart(addMonthsToKey(key, 1)), timeZone),
  };
}

export function daysBetweenInstants(a: Date, b: Date): number {
  return (b.getTime() - a.getTime()) / MS_PER_DAY;
}

export function compareInstants(a: Date, b: Date): number {
  return a.getTime() - b.getTime();
}
