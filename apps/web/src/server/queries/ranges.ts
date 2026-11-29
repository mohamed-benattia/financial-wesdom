import { addMonthsToKey, instantFromZoned, localDateOf, monthInstantRange } from '@fcc/engine';

/** Resolve a named period into an instant range in the user's time zone. */
export function resolveRange(range: string | undefined, now: Date, timeZone: string): { from?: Date; to?: Date } {
  const today = localDateOf(now, timeZone);
  const month = today.slice(0, 7);
  const startOf = (date: string) => instantFromZoned(date, { hour: 0, minute: 0 }, timeZone);
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
  switch (range ?? 'month') {
    case 'month':
      return { from: monthInstantRange(month, timeZone).start };
    case 'last-month': {
      const r = monthInstantRange(addMonthsToKey(month, -1), timeZone);
      return { from: r.start, to: new Date(r.end.getTime() - 1) };
    }
    case '30d':
      return { from: daysAgo(30) };
    case '90d':
      return { from: daysAgo(90) };
    case 'ytd':
      return { from: startOf(`${today.slice(0, 4)}-01-01`) };
    case '12m':
      return { from: daysAgo(365) };
    default:
      return {};
  }
}
