import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { categories, instruments } from '@/server/db/schema';
import { dashboard, periodBounds } from '@/server/queries/dashboard';
import { loadPortfolio, valuePortfolio } from '@/server/queries/portfolio';
import { createAccount } from '@/server/services/accounts';
import type { ServiceContext } from '@/server/services/context';
import { createAsset, recordInvestmentOperation, setPrice } from '@/server/services/investments';
import { recordOperation } from '@/server/services/ledger';
import { createPosition } from '@/server/services/trading';
import { testDb } from './support/db';

let h: DbHandle;
let ctx: ServiceContext;

beforeAll(async () => {
  h = await testDb();
  ctx = { db: h.db, userId: null, now: new Date('2026-11-14T12:00:00Z') };
});
afterAll(async () => {
  await h?.close();
});

describe('dashboard', () => {
  it('separates savings, transfers, trading, bonus and market results at household level', async () => {
    const [salary] = await h.db.select().from(categories).where(eq(categories.name, 'Salaire'));
    const [rent] = await h.db.select().from(categories).where(eq(categories.name, 'Loyer'));
    const [gold] = await h.db.select().from(instruments).where(eq(instruments.symbol, 'XAUUSD'));
    const bank = (await createAccount(ctx, { name: 'Bank', type: 'BANK', currency: 'EUR', opening: { amount: '2000', at: '2026-08-01T00:00:00Z' } })).id;
    const livret = (await createAccount(ctx, { name: 'Livret A', type: 'CASH_SAVINGS', currency: 'EUR' })).id;
    const cfd = (await createAccount(ctx, { name: 'CFD', type: 'CFD_BROKER', currency: 'EUR' })).id;
    const pea = (await createAccount(ctx, { name: 'PEA', type: 'PEA', currency: 'EUR' })).id;

    await recordOperation(ctx, { kind: 'INCOME', accountId: bank, categoryId: salary!.id, amount: '3000', occurredAt: '2026-09-28T09:00:00Z' });
    await recordOperation(ctx, { kind: 'EXPENSE', accountId: bank, categoryId: rent!.id, amount: '1200', occurredAt: '2026-10-03T09:00:00Z' });
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: livret, amount: '500', occurredAt: '2026-10-04T09:00:00Z' });
    // The reference example: deposits 500 + 300, withdrawal 100, realised profit 150 → equity 850.
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: cfd, amount: '500', occurredAt: '2026-10-05T09:00:00Z' });
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: cfd, amount: '300', occurredAt: '2026-10-06T09:00:00Z' });
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: cfd, toAccountId: bank, amount: '100', occurredAt: '2026-10-07T09:00:00Z' });
    await createPosition(ctx, {
      accountId: cfd,
      instrumentId: gold!.id,
      direction: 'BUY',
      fills: [
        { side: 'OPEN', at: '2026-10-08T09:00:00Z', volume: '0.1', price: '2000' },
        { side: 'CLOSE', at: '2026-10-08T11:00:00Z', volume: '0.1', price: '2015', pnl: '150' },
      ],
    });
    await recordOperation(ctx, { kind: 'BONUS_CREDIT', accountId: cfd, amount: '100', occurredAt: '2026-10-09T09:00:00Z' });
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: pea, amount: '1000', occurredAt: '2026-10-10T09:00:00Z' });
    const etf = await createAsset(ctx, { symbol: 'CW8', name: 'MSCI World', assetClass: 'ETF', currency: 'EUR' });
    await recordInvestmentOperation(ctx, { kind: 'BUY', accountId: pea, assetId: etf, quantity: '2', price: '400', occurredAt: '2026-10-11T09:00:00Z' });
    await setPrice(ctx, { assetId: etf, date: '2026-11-13', price: '450' });
    await setPrice(ctx, { assetId: etf, date: '2026-10-11', price: '400' });

    const pc = await loadPortfolio(h.db);
    const pv = valuePortfolio(pc, ctx.now);
    const d = await dashboard(h.db, pc, pv, '3m', ctx.now);

    expect(periodBounds('3m', pc, ctx.now).months).toEqual(['2026-09', '2026-10', '2026-11']);
    // bank 1600 + livret 500 + CFD 850 (bonus excluded) + PEA 200 cash + 2 × 450
    expect(d.netWorth.total.value).toBe('4050');
    expect(d.netWorth.excludedBrokerCredit.value).toBe('100');
    expect(d.change.start.value).toBe('2000');
    expect(d.change.change.value).toBe('2050');
    expect(d.change.income).toBe('3000');
    expect(d.change.expenses).toBe('-1200');
    expect(d.change.externalTransfers).toBe('0'); // moves between own accounts cancel out
    expect(d.change.tradingRealized).toBe('150'); // deposits/withdrawals are not results
    expect(d.change.thirdParty).toBe('0'); // a bonus credit is not personal money
    expect(d.change.marketAndValuation.value).toBe('100'); // ETF 400 → 450 on 2 units
    expect(d.spent).toBe('1200');
    expect(d.savingsRate).toBe('0.6');
    expect(d.unrealized.value).toBe('100');
    expect(d.realized.trading).toBe('150');
    expect(d.realized.total.value).toBe('150');

    const last = d.history.at(-1)!;
    expect(last.netWorth).toBe('4050');
    expect(last.savingsOnly).toBe('3800'); // 2000 + 3000 − 1200
    expect(last.results).toBe('250'); // 150 trading + 100 market
    expect(d.history[0]!.netWorth).toBe('2000');

    expect(d.cashflow.map((m) => [m.month, m.income, m.expenses, m.source])).toEqual([
      ['2026-09', '3000', '0', 'LEDGER'],
      ['2026-10', '0', '1200', 'LEDGER'],
      ['2026-11', '0', '0', 'LEDGER'],
    ]);
  });

  it('uses monthly figures only for months before transaction tracking started', async () => {
    const { setManualActual } = await import('@/server/services/budget');
    const { setSetting } = await import('@/server/services/reference');
    await setSetting(ctx, 'ledgerStartDate', '2026-10-01');
    await setManualActual(ctx, { month: '2026-09', kind: 'INCOME', amount: '3850' });
    await setManualActual(ctx, { month: '2026-09', kind: 'EXPENSE', amount: '1920' });
    const pc = await loadPortfolio(h.db);
    const d = await dashboard(h.db, pc, valuePortfolio(pc, ctx.now), '3m', ctx.now);
    expect(d.cashflow[0]).toMatchObject({ month: '2026-09', income: '3850', expenses: '1920', saved: '1930', source: 'MONTHLY_FIGURES' });
    expect(d.cashflow[1]!.source).toBe('LEDGER');
    // Net worth never uses monthly figures.
    expect(d.netWorth.total.value).toBe('4050');
  });
});
