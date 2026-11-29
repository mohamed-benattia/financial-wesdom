import { describe, expect, it } from 'vitest';
import { parseSimplePrice } from '@/server/market-data/coingecko';
import { parseEcbXml } from '@/server/market-data/ecb';

describe('market data parsers', () => {
  it('parses ECB reference rates (several days)', () => {
    const xml = `<?xml version="1.0"?><gesmes:Envelope><Cube><Cube time='2026-11-13'><Cube currency='USD' rate='1.0842'/><Cube currency='GBP' rate='0.8731'/></Cube><Cube time="2026-11-12"><Cube currency="USD" rate="1.0810"/></Cube></Cube></gesmes:Envelope>`;
    expect(parseEcbXml(xml)).toEqual([
      { date: '2026-11-13', quote: 'USD', rate: '1.0842' },
      { date: '2026-11-13', quote: 'GBP', rate: '0.8731' },
      { date: '2026-11-12', quote: 'USD', rate: '1.0810' },
    ]);
  });
  it('parses CoinGecko simple prices and ignores missing/invalid entries', () => {
    const r = parseSimplePrice({ bitcoin: { eur: 61234.5 }, ethereum: { eur: 'oops' } }, ['bitcoin', 'ethereum', 'solana'], 'EUR');
    expect([...r.entries()]).toEqual([['bitcoin', '61234.5']]);
  });
});
