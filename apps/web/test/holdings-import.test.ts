import { balancesOf, positionKey, replayPositions } from '@fcc/engine';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { assets, transactions } from '@/server/db/schema';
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
  '1,1005,2026-08-02 12:00:00,BTC/EUR,Buy,60000,0.001,60,-0.0001,BTC,Autonomous Orders', // account is USDT
  '1,1006,2026-08-03 12:00:00,ETH/USDT,Buy,2000,1,2000,-0.001,BNB,Autonomous Orders', // fee in a third coin
  '1,1007,2026-08-04 12:00:00,ETH/USDT,Buy,100,1,150,0,USDT,Autonomous Orders', // order value ≠ amount × price
].join('\n');
const bytes = new TextEncoder().encode(SPOT);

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

describe('holdings import (spot buys and sells)', () => {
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
      [6, 'ERROR'],
      [7, 'ERROR'],
      [8, 'ERROR'],
    ]);
    expect(a.trades[0]).toMatchObject({ side: 'BUY', base: 'ETH', quote: 'USDT', quantity: '1.98', feesQuote: '40' }); // 0.02 ETH × 2000
    expect(a.trades[1]).toMatchObject({ side: 'BUY', quantity: '1', feesQuote: '2.2' });
    expect(a.trades[3]).toMatchObject({ side: 'SELL', quantity: '1', feesQuote: '2.5', at: '2026-08-01T12:00:00.000Z' });
    expect(a.trades[4]!.message).toMatch(/priced in EUR/);
    expect(a.trades[5]!.message).toMatch(/Fee paid in BNB/);
    expect(a.trades[6]!.message).toMatch(/not amount × price/);
    expect(a.counts).toEqual({ NEW: 3, DUPLICATE: 0, SKIPPED: 1, ERROR: 3 });
    expect(a.newAssets).toEqual(['ETH/USDT']);
    expect(await h.db.select().from(transactions)).toHaveLength(0);
  });

  it('commits one investment operation per NEW row, creates the asset, and books the cash exactly', async () => {
    const r = await commitHoldingsCsv(ctx, bytes, 'bingx-spot.csv', options());
    batchId = r.batchId;
    expect(r).toMatchObject({ created: 3, duplicates: 0, skipped: 1, errors: 3, assetsCreated: ['ETH/USDT'] });
    const [eth] = await h.db.select().from(assets).where(and(eq(assets.symbol, 'ETH'), eq(assets.currency, 'USDT')));
    expect(eth).toMatchObject({ assetClass: 'CRYPTO', name: 'ETH' });

    // cash: −4000 (buy 1) −2202.2 (buy 2) +2497.5 (sell, net of 2.5 fee) = −3704.7 USDT
    const ledger = await loadLedger(h.db, { accountIds: [acct] });
    expect(balancesOf(ledger, acct).cash.get('USDT').toFixed()).toBe('-3704.7');

    // 1.98 + 1 − 1 = 1.98 ETH left; average cost over the 2.98 ETH bought: 6202.2 / 2.98
    const position = replayPositions(ledger, { baseCurrency: 'USDT', timeZone: 'UTC' }).get(positionKey(acct, eth!.id))!;
    expect(position.quantity.toFixed()).toBe('1.98');
    expect(Number(position.averageCost!.toFixed(6))).toBeCloseTo(6202.2 / 2.98, 4);
    expect(Number(position.realized.toFixed(6))).toBeCloseTo(2497.5 - 6202.2 / 2.98, 4);
    expect(position.issues).toEqual([]);
  });

  it('never imports the same orders twice', async () => {
    const again = await commitHoldingsCsv(ctx, bytes, 'bingx-spot.csv', options());
    expect(again).toMatchObject({ created: 0, duplicates: 3, errors: 3 });
  });

  it('rolls back: the buys and sells are voided, and the same file can be imported again', async () => {
    await rollbackImport(ctx, batchId);
    expect(await loadLedger(h.db, { accountIds: [acct] })).toHaveLength(0);
    const again = await commitHoldingsCsv(ctx, bytes, 'bingx-spot.csv', options());
    expect(again.created).toBe(3);
  });

  it('refuses accounts that do not hold investments', async () => {
    const cfd = (await createAccount(ctx, { name: 'CFD USDT', type: 'CFD_BROKER', currency: 'USDT' })).id;
    await expect(analyzeHoldingsCsv(h.db, bytes, 'bingx-spot.csv', { ...options(), accountId: cfd })).rejects.toThrow(/does not hold investments/);
  });
});
