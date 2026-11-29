import { isNotNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { assets, prices } from '../db/schema';

/**
 * CoinGecko public API (free, no key, rate-limited). Only used when you click
 * "Update crypto prices"; only public coin ids are sent.
 */
export const COINGECKO_SIMPLE = 'https://api.coingecko.com/api/v3/simple/price';

export function parseSimplePrice(json: unknown, ids: string[], vsCurrency: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!json || typeof json !== 'object') return out;
  for (const id of ids) {
    const entry = (json as Record<string, Record<string, unknown>>)[id];
    const value = entry?.[vsCurrency.toLowerCase()];
    // JSON numbers become decimal strings via their shortest round-trip representation.
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) out.set(id, String(value));
  }
  return out;
}

/** Fetch today's price of every asset with a CoinGecko id, in each asset's own quote currency. */
export async function updateCryptoPrices(db: DbOrTx, today: string, fetcher: typeof fetch = fetch): Promise<{ updated: number; missing: string[] }> {
  const rows = await db.select().from(assets).where(isNotNull(assets.coingeckoId));
  const byCurrency = new Map<string, typeof rows>();
  for (const a of rows) byCurrency.set(a.currency, [...(byCurrency.get(a.currency) ?? []), a]);
  let updated = 0;
  const missing: string[] = [];
  for (const [currency, list] of byCurrency) {
    const ids = list.map((a) => a.coingeckoId!);
    const url = `${COINGECKO_SIMPLE}?ids=${encodeURIComponent(ids.join(','))}&vs_currencies=${currency.toLowerCase()}`;
    const res = await fetcher(url, { signal: AbortSignal.timeout(20_000), headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`CoinGecko responded ${res.status}`);
    const parsed = parseSimplePrice(await res.json(), ids, currency);
    for (const a of list) {
      const price = parsed.get(a.coingeckoId!);
      if (!price) {
        missing.push(a.symbol);
        continue;
      }
      await db
        .insert(prices)
        .values({ assetId: a.id, date: today, price, currency: a.currency, source: 'COINGECKO' })
        .onConflictDoUpdate({ target: [prices.assetId, prices.date, prices.source], set: { price } });
      updated++;
    }
  }
  return { updated, missing };
}
