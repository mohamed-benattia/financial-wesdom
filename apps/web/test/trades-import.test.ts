import { balancesOf } from '@fcc/engine';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { instruments, positions } from '@/server/db/schema';
import { analyzeTradesCsv, commitTradesCsv, parseCsv, parseTimestamp, suggestMapping } from '@/server/importers/trades-csv';
import { rollbackImport } from '@/server/importers/workbook-commit';
import { loadLedger } from '@/server/ledger/repository';
import { createAccount } from '@/server/services/accounts';
import type { ServiceContext } from '@/server/services/context';
import { recordOperation } from '@/server/services/ledger';
import { testDb } from './support/db';

let h: DbHandle;
let ctx: ServiceContext;
let cfd: string;

const MT5 = [
  'Time;Position;Symbol;Type;Volume;Price;S / L;T / P;Time;Price;Commission;Swap;Profit',
  '2026.10.01 10:00:00;;;Balance;;;;;;;;;"1 000,00"',
  '2026.10.08 12:00:00;5001;XAUUSD;buy;0,10;2000,00;1990;2030;2026.10.08 14:30:00;2005,00;-3,50;-1,20;50,00',
  '2026.10.09 09:15:00;5002;GER40;sell;1;19 500,5;;;2026.10.09 10:00:00;19 480,5;0;0;20,00',
  '2026.10.09 11:00:00;5003;XAUUSD;buy;0,10;;;;2026.10.09 12:00:00;2001;0;0;10',
  '2026.10.08 12:00:00;5001;XAUUSD;buy;0,10;2000,00;1990;2030;2026.10.08 14:30:00;2005,00;-3,50;-1,20;50,00',
  '2026.10.10 09:00:00;5004;XAUUSD;buy limit;0,10;1980;;;;;;;',
].join('\r\n');
const bytes = new TextEncoder().encode(`﻿${MT5}`);

beforeAll(async () => {
  h = await testDb();
  ctx = { db: h.db, userId: null, now: new Date('2026-11-14T12:00:00Z') };
  const bank = (await createAccount(ctx, { name: 'Bank', type: 'BANK', currency: 'EUR', opening: { amount: '5000', at: '2026-09-01T00:00:00Z' } })).id;
  cfd = (await createAccount(ctx, { name: 'CFD', type: 'CFD_BROKER', currency: 'EUR' })).id;
  await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: cfd, amount: '1000', occurredAt: '2026-10-01T07:00:00Z' });
});
afterAll(async () => {
  await h?.close();
});

describe('CSV parsing & mapping', () => {
  it('handles BOM, quotes, semicolons and MetaTrader duplicate headers', () => {
    const t = parseCsv(`﻿${MT5}`);
    expect(t.delimiter).toBe(';');
    expect(t.rows[0]![12]).toBe('1 000,00');
    expect(suggestMapping(t.headers)).toEqual({ ticket: 1, symbol: 2, direction: 3, volume: 4, commission: 10, swap: 11, profit: 12, stopLoss: 6, takeProfit: 7, comment: null, closeTime: 8, closePrice: 9, openTime: 0, openPrice: 5 });
    expect(parseCsv('a,"b ""quoted"", c",d\n1,2,3').rows).toEqual([['1', '2', '3']]);
    expect(parseCsv('a,"b ""quoted"", c",d\n1,2,3').headers).toEqual(['a', 'b "quoted", c', 'd']);
  });

  it('reads broker-server timestamps in the zone you choose', () => {
    expect(parseTimestamp('2026.10.08 12:00:00', 'YMD', 'Europe/Athens')!.toISOString()).toBe('2026-10-08T09:00:00.000Z'); // EEST = UTC+3
    expect(parseTimestamp('08/12/2026 12:00', 'DMY', 'Europe/Athens')!.toISOString()).toBe('2026-12-08T10:00:00.000Z'); // EET = UTC+2
    expect(parseTimestamp('12/08/2026 12:00', 'MDY', 'UTC')!.toISOString()).toBe('2026-12-08T12:00:00.000Z');
    expect(parseTimestamp('2026-10-08T12:00:00+02:00', 'DMY', 'UTC')!.toISOString()).toBe('2026-10-08T10:00:00.000Z');
    expect(parseTimestamp('31/02/2026', 'DMY', 'UTC')).toBeNull();
  });
});

describe('broker trades import', () => {
  let batchId: string;

  it('previews: trades vs non-trades, errors and duplicates, nothing written', async () => {
    const a = await analyzeTradesCsv(h.db, bytes, 'history.csv', { accountId: cfd, timeZone: 'Europe/Athens' });
    expect(a.detected).toEqual({ decimalSeparator: ',', dateOrder: 'YMD' });
    expect(a.trades.map((t) => [t.row, t.status])).toEqual([
      [2, 'SKIPPED'], // the deposit is NOT a trade result
      [3, 'NEW'],
      [4, 'NEW'],
      [5, 'ERROR'], // no open price
      [6, 'DUPLICATE'], // same ticket twice in the file
      [7, 'SKIPPED'], // pending order
    ]);
    const gold = a.trades[1]!;
    expect(gold).toMatchObject({ ticket: '5001', symbol: 'XAUUSD', direction: 'BUY', volume: '0.1', openPrice: '2000', closePrice: '2005', commission: '-3.5', swap: '-1.2', profit: '50', openAt: '2026-10-08T09:00:00.000Z' });
    expect(a.trades[2]).toMatchObject({ symbol: 'GER40', direction: 'SELL', openPrice: '19500.5', profit: '20' });
    expect(a.unknownSymbols).toEqual(['GER40']);
    expect(await h.db.select().from(positions)).toHaveLength(0);
  });

  it('commits one position per trade, creates missing instruments, and never duplicates', async () => {
    const options = { accountId: cfd, timeZone: 'Europe/Athens', mapping: suggestMapping(parseCsv(MT5).headers), decimalSeparator: ',' as const, dateOrder: 'YMD' as const };
    const r = await commitTradesCsv(ctx, bytes, 'history.csv', options);
    batchId = r.batchId;
    expect(r).toMatchObject({ created: 2, duplicates: 1, skipped: 2, errors: 1, instrumentsCreated: ['GER40'] });
    const ledger = await loadLedger(h.db, { accountIds: [cfd] });
    // 1000 deposited (by transfer, not by the file) + 50 − 3.5 − 1.2 + 20
    expect(balancesOf(ledger, cfd).cash.get('EUR').toFixed()).toBe('1065.3');
    const [ger] = await h.db.select().from(instruments).where(eq(instruments.symbol, 'GER40'));
    expect(ger!.notes).toMatch(/Created by the import/);

    const again = await commitTradesCsv(ctx, bytes, 'history.csv', options);
    expect(again.created).toBe(0);
    expect(again.duplicates).toBe(3);
  });

  it('rolls back: the imported positions are deleted and their ledger entries voided', async () => {
    await rollbackImport(ctx, batchId);
    const ledger = await loadLedger(h.db, { accountIds: [cfd] });
    expect(balancesOf(ledger, cfd).cash.get('EUR').toFixed()).toBe('1000');
    const live = (await h.db.select().from(positions)).filter((p) => !p.deletedAt);
    expect(live).toHaveLength(0);
  });
});
