import { eq } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { categories, instruments } from '@/server/db/schema';
import { csvCell } from '@/server/exports/csv';
import { reportXlsx, summaryCsv, transactionsCsv } from '@/server/exports/report-export';
import { loadPortfolio } from '@/server/queries/portfolio';
import { buildReport, reportPeriod } from '@/server/queries/report';
import { listTransactions } from '@/server/queries/transactions';
import { createAccount } from '@/server/services/accounts';
import { saveMonthlyReview, upsertBudgetLine } from '@/server/services/budget';
import type { ServiceContext } from '@/server/services/context';
import { createAsset, recordInvestmentOperation, setPrice } from '@/server/services/investments';
import { recordOperation } from '@/server/services/ledger';
import { createPosition } from '@/server/services/trading';
import { testDb } from './support/db';

let h: DbHandle;
let ctx: ServiceContext;
const NOW = new Date('2026-11-14T12:00:00Z');
const TZ = 'Europe/Paris';

beforeAll(async () => {
  h = await testDb();
  ctx = { db: h.db, userId: null, now: NOW };
});
afterAll(async () => {
  await h?.close();
});

describe('report periods', () => {
  it('defaults to the last complete month / quarter / year and navigates', () => {
    const m = reportPeriod(undefined, undefined, NOW, TZ, 'fr-FR');
    expect([m.kind, m.key, m.label, m.partial, m.prevKey, m.nextKey]).toEqual(['month', '2026-10', 'octobre 2026', false, '2026-09', '2026-11']);
    expect(m.end.toISOString()).toBe('2026-10-31T22:59:59.999Z'); // end of October, Paris time (CET)
    expect(m.start.toISOString()).toBe('2026-09-30T21:59:59.999Z');
    const q = reportPeriod('quarter', undefined, NOW, TZ, 'en-GB');
    expect([q.key, q.months, q.prevKey, q.nextKey]).toEqual(['2026-Q3', ['2026-07', '2026-08', '2026-09'], '2026-Q2', '2026-Q4']);
    const y = reportPeriod('year', '2026', NOW, TZ, 'en-GB');
    expect([y.months.length, y.partial, y.nextKey, y.end]).toEqual([11, true, null, NOW]); // current year: to date
    expect(reportPeriod('month', '2027-03', NOW, TZ, 'en-GB').key).toBe('2026-11'); // the future is clamped
    expect(reportPeriod('quarter', 'nonsense', NOW, TZ, 'en-GB').key).toBe('2026-Q3');
  });
});

describe('monthly report', () => {
  it('summarises the month from facts, with budget variance, trading, investments and observations', async () => {
    const [salary] = await h.db.select().from(categories).where(eq(categories.name, 'Salaire'));
    const [rent] = await h.db.select().from(categories).where(eq(categories.name, 'Loyer'));
    const [gold] = await h.db.select().from(instruments).where(eq(instruments.symbol, 'XAUUSD'));
    const bank = (await createAccount(ctx, { name: 'Bank', type: 'BANK', currency: 'EUR', opening: { amount: '2000', at: '2026-08-01T00:00:00Z' } })).id;
    const cfd = (await createAccount(ctx, { name: 'CFD', type: 'CFD_BROKER', currency: 'EUR' })).id;
    const pea = (await createAccount(ctx, { name: 'PEA', type: 'PEA', currency: 'EUR' })).id;
    await recordOperation(ctx, { kind: 'INCOME', accountId: bank, categoryId: salary!.id, amount: '3000', occurredAt: '2026-10-28T09:00:00Z' });
    await recordOperation(ctx, { kind: 'EXPENSE', accountId: bank, categoryId: rent!.id, amount: '1200', occurredAt: '2026-10-03T09:00:00Z', description: '=HYPERLINK("http://evil")' });
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: cfd, amount: '800', occurredAt: '2026-10-05T09:00:00Z' });
    await createPosition(ctx, {
      accountId: cfd,
      instrumentId: gold!.id,
      direction: 'BUY',
      fills: [
        { side: 'OPEN', at: '2026-10-08T09:00:00Z', volume: '0.1', price: '2000' },
        { side: 'CLOSE', at: '2026-10-08T11:00:00Z', volume: '0.1', price: '2015', pnl: '150' },
      ],
    });
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: pea, amount: '1000', occurredAt: '2026-10-10T09:00:00Z' });
    const etf = await createAsset(ctx, { symbol: 'CW8', name: 'MSCI World', assetClass: 'ETF', currency: 'EUR' });
    await recordInvestmentOperation(ctx, { kind: 'BUY', accountId: pea, assetId: etf, quantity: '2', price: '400', occurredAt: '2026-10-11T09:00:00Z' });
    await setPrice(ctx, { assetId: etf, date: '2026-10-30', price: '420' });
    await upsertBudgetLine(ctx, { month: '2026-10', kind: 'EXPENSE', categoryId: rent!.id, planned: '1000' });
    await upsertBudgetLine(ctx, { month: '2026-10', kind: 'INCOME', categoryId: salary!.id, planned: '3000' });
    await saveMonthlyReview(ctx, { month: '2026-10', wentWell: 'Kept the trading plan', overBudget: 'Rent', mood: 4 });

    const pc = await loadPortfolio(h.db);
    const period = reportPeriod('month', '2026-10', NOW, TZ, 'en-GB');
    const r = await buildReport(h.db, pc, period, NOW);

    expect(r.change.start.value).toBe('2000');
    // bank 2000 + 3000 − 1200 − 800 − 1000 = 2000 ; CFD 950 ; PEA 200 + 2 × 420
    expect(r.change.end.value).toBe('3990');
    expect([r.change.income, r.change.expenses, r.change.tradingRealized, r.change.externalTransfers]).toEqual(['3000', '-1200', '150', '0']);
    expect(r.change.marketAndValuation.value).toBe('40');
    expect(r.totals).toMatchObject({ income: '3000', expenses: '1200', saved: '1800', savingsRate: '0.6' });
    expect(r.income.map((c) => [c.name, c.amount])).toEqual([['Salaire', '3000']]);
    expect(r.expenses.map((c) => [c.name, c.amount])).toEqual([['Loyer', '1200']]);
    const rentLine = r.budget.lines.find((l) => l.label === 'Loyer')!;
    expect([rentLine.planned, rentLine.actual, rentLine.variance]).toEqual(['1000', '1200', '200']);
    expect(r.trading.stats?.count).toBe(1);
    expect(r.trading.realized).toBe('150');
    expect(r.trading.other).toBe('0'); // every euro of the result comes from the closed trade
    expect(r.investments).toMatchObject({ contributions: '1000', end: { value: '1040' }, start: { value: '0' } });
    expect(r.observations).toEqual([expect.objectContaining({ month: '2026-10', wentWell: 'Kept the trading plan', mood: 4 })]);

    // ---- exports ----
    const csv = summaryCsv(r);
    expect(csv.startsWith('﻿section,item,amount,planned,variance,note\r\n')).toBe(true);
    expect(csv).toContain('Expenses by category,Logement › Loyer,1200,,,\r\n');
    expect(csv).toContain('Budget — Expenses,Loyer,1200,1000,200,');
    const txs = (await listTransactions(h.db, { from: new Date(period.start.getTime() + 1), to: period.end, limit: 10_000 })).rows;
    const txCsv = transactionsCsv(txs, TZ);
    expect(txCsv).toContain(`"'=HYPERLINK(""http://evil"")"`); // neutralised formula
    expect(txCsv).toContain('2026-10-03 11:00'); // local time
    const xlsx = await reportXlsx(r, txs, { tz: TZ, currency: 'EUR', generatedAt: NOW });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsx as unknown as Parameters<typeof wb.xlsx.load>[0]);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Summary', 'Categories', 'Budget', 'Accounts', 'Transactions', 'Observations']);
    const row = wb.getWorksheet('Categories')!.getRow(2);
    expect([row.getCell(1).value, row.getCell(3).value, row.getCell(4).value]).toEqual(['Income', 'Salaire', 3000]);
  });

  it('neutralises spreadsheet formulas but keeps numbers numeric', () => {
    expect(csvCell('-12.5')).toBe('-12.5');
    expect(csvCell('+33 6 12')).toBe("'+33 6 12");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell(null)).toBe('');
  });
});
