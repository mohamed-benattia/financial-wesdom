import { FxTable, balancesOf, dec, positionKey, replayPositions } from '@fcc/engine';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { assets, fxRates, transactions } from '@/server/db/schema';
import { analyzeHoldingsCsv, commitHoldingsCsv, suggestHoldingsMapping } from '@/server/importers/holdings-csv';
import { parseCsv } from '@/server/importers/trades-csv';
import { rollbackImport } from '@/server/importers/workbook-commit';
import { loadLedger } from '@/server/ledger/repository';
import { createAccount } from '@/server/services/accounts';
import type { ServiceContext } from '@/server/services/context';
import { testDb } from './support/db';

let h: DbHandle;
let ctx: ServiceContext;

// BingX spot export shape: one independent row per buy or sell.
const SPOT = [
  'UID,Order No.,Time(Asia/Shanghai),Pair,Type,Price,Amount,Order Value,Fee,Fee Coin,Order Type',
  '1,1001,2026-06-05 10:00:00,ETH/USDT,Buy,2000,2,4000,-0.02,ETH,Autonomous Orders', // fee taken in ETH: 1.98 arrive
  '1,1002,2026-07-01 10:00:00,ETH/USDT,Buy,2200,1,2200,-2.2,USDT,Autonomous Orders', // fee taken in USDT
  '1,1003,2026-07-10 09:00:00,USDT,Deposit,,,,,USDT,Deposit', // not a purchase
  '1,1004,2026-08-01 12:00:00,ETH/USDT,Sell,2500,1,2500,-2.5,USDT,Autonomous Orders',
  '1,1005,2026-08-02 12:00:00,BTC/USDC,Buy,60000,0.001,60,-0.0001,BTC,Autonomous Orders', // USDC-priced, fee in BTC
  '1,1006,2026-08-03 12:00:00,ETH/USDT,Buy,2000,1,2000,-0.001,BNB,Autonomous Orders', // fee in a third coin
  '1,1007,2026-08-04 12:00:00,ETH/USDT,Buy,100,1,150,0,USDT,Autonomous Orders', // order value ≠ amount × price
].join('\n');
const bytes = new TextEncoder().encode(SPOT);

// ECB reference rates (USD per EUR) for the trade days, in the ECB XML layout.
const USD_PER_EUR: Record<string, string> = { '2026-06-05': '1.10', '2026-07-01': '1.20', '2026-08-01': '1.25', '2026-08-02': '1.25' };
const ecbXml = `<gesmes:Envelope><Cube>${Object.entries(USD_PER_EUR)
  .map(([d, r]) => `<Cube time='${d}'><Cube currency='USD' rate='${r}'/></Cube>`)
  .join('')}</Cube></gesmes:Envelope>`;
const fakeEcb = (async () => new Response(ecbXml, { status: 200 })) as unknown as typeof fetch;
const brokenEcb = (async () => {
  throw new Error('offline');
}) as unknown as typeof fetch;

beforeAll(async () => {
  h = await testDb();
  ctx = { db: h.db, userId: null, now: new Date('2026-11-14T12:00:00Z') };
});
afterAll(async () => {
  await h?.close();
});

describe('holdings CSV parsing', () => {
  it('maps the BingX headers, including "Time(Asia/Shanghai)"', () => {
    expect(suggestHoldingsMapping(parseCsv(SPOT).headers)).toEqual({ orderNo: 1, time: 2, pair: 3, side: 4, price: 5, amount: 6, orderValue: 7, fee: 8, feeCoin: 9 });
  });
});

describe('holdings import (spot buys and sells, USDT account)', () => {
  let acct: string;
  let batchId: string;
  const options = () => ({ accountId: acct, timeZone: 'UTC', mapping: suggestHoldingsMapping(parseCsv(SPOT).headers), decimalSeparator: '.' as const, dateOrder: 'YMD' as const });

  beforeAll(async () => {
    acct = (await createAccount(ctx, { name: 'BingX spot', type: 'CRYPTO_EXCHANGE', currency: 'USDT' })).id;
  });

  it('previews each row: buys and sells are trades, deposits are skipped, bad rows are errors, nothing is written', async () => {
    const a = await analyzeHoldingsCsv(h.db, bytes, 'bingx-spot.csv', options());
    expect(a.detected).toEqual({ decimalSeparator: '.', dateOrder: 'YMD' });
    expect(a.trades.map((t) => [t.row, t.status])).toEqual([
      [2, 'NEW'],
      [3, 'NEW'],
      [4, 'SKIPPED'],
      [5, 'NEW'],
      [6, 'NEW'],
      [7, 'ERROR'],
      [8, 'ERROR'],
    ]);
    expect(a.trades[0]).toMatchObject({ side: 'BUY', base: 'ETH', quote: 'USDT', quantity: '1.98', feesQuote: '40' }); // 0.02 ETH × 2000
    expect(a.trades[1]).toMatchObject({ side: 'BUY', quantity: '1', feesQuote: '2.2' });
    expect(a.trades[3]).toMatchObject({ side: 'SELL', quantity: '1', feesQuote: '2.5', at: '2026-08-01T12:00:00.000Z' });
    expect(a.trades[4]).toMatchObject({ base: 'BTC', quote: 'USDC', quantity: '0.0009', feesQuote: '6' });
    expect(a.trades[5]!.message).toMatch(/Fee paid in BNB/);
    expect(a.trades[6]!.message).toMatch(/not amount × price/);
    expect(a.counts).toEqual({ NEW: 4, DUPLICATE: 0, SKIPPED: 1, ERROR: 2 });
    expect(a.newAssets).toEqual(['ETH/USDT', 'BTC/USDC']);
    expect(a.baseCurrency).toBe('EUR');
    expect(a.fxMissing).toBe(4); // no EUR rates stored yet: shown as missing, never guessed
    expect(await h.db.select().from(transactions)).toHaveLength(0);
  });

  it('commits one investment operation per NEW row, fetches the ECB rates, and books the cash exactly in each coin', async () => {
    const r = await commitHoldingsCsv(ctx, bytes, 'bingx-spot.csv', options(), { fetcher: fakeEcb });
    batchId = r.batchId;
    expect(r).toMatchObject({ created: 4, duplicates: 0, skipped: 1, errors: 2, assetsCreated: ['ETH/USDT', 'BTC/USDC'], fxWarning: null });
    expect(r.fxFetched).toEqual(['USD']);
    const [eth] = await h.db.select().from(assets).where(and(eq(assets.symbol, 'ETH'), eq(assets.currency, 'USDT')));
    expect(eth).toMatchObject({ assetClass: 'CRYPTO', name: 'ETH' });

    // USDT: −4000 (buy 1) −2202.2 (buy 2) +2497.5 (sell, net of 2.5 fee) = −3704.7 ; USDC: −(54 + 6) for the BTC buy
    const ledger = await loadLedger(h.db, { accountIds: [acct] });
    expect(balancesOf(ledger, acct).cash.get('USDT').toFixed()).toBe('-3704.7');
    expect(balancesOf(ledger, acct).cash.get('USDC').toFixed()).toBe('-60');

    // 1.98 + 1 − 1 = 1.98 ETH left; average cost over the 2.98 ETH bought: 6202.2 / 2.98
    const position = replayPositions(ledger, { baseCurrency: 'USDT', timeZone: 'UTC' }).get(positionKey(acct, eth!.id))!;
    expect(position.quantity.toFixed()).toBe('1.98');
    expect(Number(position.averageCost!.toFixed(6))).toBeCloseTo(6202.2 / 2.98, 4);
    expect(Number(position.realized.toFixed(6))).toBeCloseTo(2497.5 - 6202.2 / 2.98, 4);
    expect(position.issues).toEqual([]);
  });

  it('never imports the same orders twice', async () => {
    const again = await commitHoldingsCsv(ctx, bytes, 'bingx-spot.csv', options(), { fetcher: fakeEcb });
    expect(again).toMatchObject({ created: 0, duplicates: 4, errors: 2, fxFetched: [] });
  });

  it('rolls back: the buys and sells are voided, and the same file can be imported again', async () => {
    await rollbackImport(ctx, batchId);
    expect(await loadLedger(h.db, { accountIds: [acct] })).toHaveLength(0);
    const again = await commitHoldingsCsv(ctx, bytes, 'bingx-spot.csv', options(), { fetcher: fakeEcb });
    expect(again.created).toBe(4);
  });

  it('refuses accounts that do not hold investments', async () => {
    const cfd = (await createAccount(ctx, { name: 'CFD USDT', type: 'CFD_BROKER', currency: 'USDT' })).id;
    await expect(analyzeHoldingsCsv(h.db, bytes, 'bingx-spot.csv', { ...options(), accountId: cfd })).rejects.toThrow(/does not hold investments/);
  });
});

describe('EUR base currency with USDT trades', () => {
  let eurAcct: string;

  beforeAll(async () => {
    eurAcct = (await createAccount(ctx, { name: 'BingX EUR view', type: 'CRYPTO_EXCHANGE', currency: 'EUR' })).id;
  });

  it('imports USDT trades into a EUR account and values them in EUR at each trade date', async () => {
    const r = await commitHoldingsCsv(ctx, bytes, 'bingx-spot.csv', { ...options(eurAcct) }, { fetcher: fakeEcb });
    expect(r.created).toBe(4);

    const [eth] = await h.db.select().from(assets).where(and(eq(assets.symbol, 'ETH'), eq(assets.currency, 'USDT')));
    const ledger = await loadLedger(h.db, { accountIds: [eurAcct] });
    expect(balancesOf(ledger, eurAcct).cash.get('USDT').toFixed()).toBe('-3704.7'); // the exchange's real USDT
    const fx = new FxTable((await h.db.select().from(fxRates)).map((x) => ({ date: x.date, base: x.base, quote: x.quote, rate: dec(x.rate) })));
    const pos = replayPositions(ledger, { baseCurrency: 'EUR', fx, timeZone: 'UTC' }).get(positionKey(eurAcct, eth!.id))!;

    // Cost in USDT as traded; base value uses each trade day's ECB rate (USD per EUR):
    // buys 4000 @1.10 and 2202.2 @1.20 → pool 5471.5; sale 2497.5 USDT @1.25 = 1998 EUR.
    const pool = 4000 / 1.1 + 2202.2 / 1.2;
    expect(Number(pos.realizedBase!.toFixed(6))).toBeCloseTo(1998 - pool / 2.98, 2);
    expect(pos.quantity.toFixed()).toBe('1.98');
  });

  it('shows the EUR value of each trade in the preview, once the rates are stored', async () => {
    const a = await analyzeHoldingsCsv(h.db, bytes, 'bingx-spot.csv', options(eurAcct));
    expect(a.baseCurrency).toBe('EUR');
    expect(a.fxMissing).toBe(0);
    expect(Number(a.trades[1]!.baseValue)).toBeCloseTo(2200 / 1.2, 6); // gross order value, fee excluded
    expect(Number(a.trades[4]!.baseValue)).toBeCloseTo(60 / 1.25, 6);
  });

  it('still imports when the ECB cannot be reached, and says so', async () => {
    const acct = (await createAccount(ctx, { name: 'Offline import', type: 'CRYPTO_EXCHANGE', currency: 'EUR' })).id;
    const early = new TextEncoder().encode(['UID,Order No.,Time,Pair,Type,Price,Amount,Order Value,Fee,Fee Coin', '1,2001,2025-12-01 10:00:00,ETH/USDT,Buy,1500,1,1500,0,USDT'].join('\n'));
    const r = await commitHoldingsCsv(ctx, early, 'early.csv', options(acct), { fetcher: brokenEcb });
    expect(r.created).toBe(1);
    expect(r.fxFetched).toEqual([]);
    expect(r.fxWarning).toMatch(/could not be fetched.*offline/);
  });

  function options(accountId: string) {
    return { accountId, timeZone: 'UTC', mapping: suggestHoldingsMapping(parseCsv(SPOT).headers), decimalSeparator: '.' as const, dateOrder: 'YMD' as const };
  }
});
