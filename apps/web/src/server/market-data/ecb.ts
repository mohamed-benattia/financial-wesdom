import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { fxRates } from '../db/schema';

/**
 * European Central Bank reference rates (free, official, no API key).
 * Daily: ~30 currencies vs EUR, published around 16:00 CET on TARGET business days.
 */
export const ECB_DAILY = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
export const ECB_90D = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml';
export const ECB_HISTORY = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml';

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

/** Fetch and upsert ECB rates. Returns the number of rates stored. */
export async function importEcbRates(db: DbOrTx, url = ECB_90D, fetcher: typeof fetch = fetch): Promise<number> {
  const res = await fetcher(url, { signal: AbortSignal.timeout(20_000), headers: { Accept: 'application/xml' } });
  if (!res.ok) throw new Error(`ECB responded ${res.status}`);
  const rates = parseEcbXml(await res.text());
  for (const r of rates) {
    await db
      .insert(fxRates)
      .values({ date: r.date, base: 'EUR', quote: r.quote, rate: r.rate, source: 'ECB' })
      .onConflictDoUpdate({ target: [fxRates.date, fxRates.base, fxRates.quote, fxRates.source], set: { rate: r.rate } });
  }
  return rates.length;
}

export async function hasRate(db: DbOrTx, date: string, quote: string): Promise<boolean> {
  const rows = await db.select({ id: fxRates.id }).from(fxRates).where(and(eq(fxRates.date, date), eq(fxRates.quote, quote)));
  return rows.length > 0;
}
