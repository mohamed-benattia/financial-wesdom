import { and, eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { fxRates } from '../db/schema';

/**
 * European Central Bank reference rates (free, official, no API key).
 * Daily: ~30 currencies vs EUR, published around 16:00 CET on TARGET business days.
 */
export const ECB_DAILY = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
export const ECB_90D = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml';
export const ECB_HISTORY = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml';

/** Currencies the ECB publishes against EUR (stablecoins such as USDT/USDC are pegged in the FX table instead). */
export const ECB_CURRENCIES = ['USD', 'JPY', 'BGN', 'CZK', 'DKK', 'GBP', 'HUF', 'PLN', 'RON', 'SEK', 'CHF', 'ISK', 'NOK', 'TRY', 'AUD', 'BRL', 'CAD', 'CNY', 'HKD', 'IDR', 'ILS', 'INR', 'KRW', 'MXN', 'MYR', 'NZD', 'PHP', 'SGD', 'THB', 'ZAR'] as const;

export interface EcbRate {
  date: string;
  quote: string;
  rate: string;
}

/** Parse ECB XML: <Cube time="2026-11-13"><Cube currency="USD" rate="1.0842"/>…</Cube> */
export function parseEcbXml(xml: string): EcbRate[] {
  const out: EcbRate[] = [];
  const dayRe = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]\s*>([\s\S]*?)<\/Cube>/g;
  for (const day of xml.matchAll(dayRe)) {
    const date = day[1]!;
    for (const r of day[2]!.matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]\s*\/>/g)) {
      out.push({ date, quote: r[1]!, rate: r[2]! });
    }
  }
  return out;
}

/** Fetch and upsert ECB rates (optionally only some currencies). Returns the number of rates stored. */
export async function importEcbRates(db: DbOrTx, url = ECB_90D, fetcher: typeof fetch = fetch, options: { quotes?: readonly string[] } = {}): Promise<number> {
  const res = await fetcher(url, { signal: AbortSignal.timeout(20_000), headers: { Accept: 'application/xml' } });
  if (!res.ok) throw new Error(`ECB responded ${res.status}`);
  const wanted = options.quotes ? new Set(options.quotes) : null;
  const rates = parseEcbXml(await res.text()).filter((r) => !wanted || wanted.has(r.quote));
  // Batches keep the round trips low (the full history is ~6,000 days).
  for (let i = 0; i < rates.length; i += 500) {
    await db
      .insert(fxRates)
      .values(rates.slice(i, i + 500).map((r) => ({ date: r.date, base: 'EUR', quote: r.quote, rate: r.rate, source: 'ECB' })))
      .onConflictDoUpdate({ target: [fxRates.date, fxRates.base, fxRates.quote, fxRates.source], set: { rate: sql`excluded.rate` } });
  }
  return rates.length;
}

function daysBefore(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * Make sure ECB rates reach back to `earliest` for each currency in `currencies`, fetching only what is
 * missing: the 90-day feed for recent dates, the full history otherwise. Currencies the ECB does not
 * publish are ignored (they show as missing FX, never as a guessed rate).
 */
export async function ensureEcbRates(db: DbOrTx, need: { currencies: readonly string[]; earliest: string; today: string }, fetcher: typeof fetch = fetch): Promise<{ fetched: string[] }> {
  const wanted = [...new Set(need.currencies)].filter((c) => (ECB_CURRENCIES as readonly string[]).includes(c));
  const missing: string[] = [];
  for (const c of wanted) {
    const [row] = await db
      .select({ first: sql<string | null>`min(${fxRates.date})` })
      .from(fxRates)
      .where(and(eq(fxRates.base, 'EUR'), eq(fxRates.quote, c), eq(fxRates.source, 'ECB')));
    if (!row?.first || row.first > need.earliest) missing.push(c);
  }
  if (missing.length === 0) return { fetched: [] };
  const recent = need.earliest >= daysBefore(need.today, 85);
  await importEcbRates(db, recent ? ECB_90D : ECB_HISTORY, fetcher, { quotes: missing });
  return { fetched: missing };
}

export async function hasRate(db: DbOrTx, date: string, quote: string): Promise<boolean> {
  const rows = await db.select({ id: fxRates.id }).from(fxRates).where(and(eq(fxRates.date, date), eq(fxRates.quote, quote)));
  return rows.length > 0;
}
