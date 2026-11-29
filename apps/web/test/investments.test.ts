import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { investmentsOverview } from '@/server/queries/investments';
import { loadPortfolio, valuePortfolio } from '@/server/queries/portfolio';
import { createAccount } from '@/server/services/accounts';
import type { ServiceContext } from '@/server/services/context';
import { createAsset, recordInvestmentOperation, setPrice } from '@/server/services/investments';
import { recordOperation } from '@/server/services/ledger';
import { createSnapshot } from '@/server/services/snapshots';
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

describe('long-term investments end to end', () => {
  it('PRU, realised and unrealised P&L, statement-valued plans and allocation', async () => {
    const bank = (await createAccount(ctx, { name: 'Bank', type: 'BANK', currency: 'EUR', opening: { amount: '10000', at: '2026-01-01T00:00:00Z' } })).id;
    const pea = (await createAccount(ctx, { name: 'PEA', type: 'PEA', currency: 'EUR' })).id;
    const peg = (await createAccount(ctx, { name: 'PEG', type: 'EMPLOYEE_SAVINGS', currency: 'EUR' })).id;
    const etf = await createAsset(ctx, { symbol: 'CW8', name: 'Amundi MSCI World', assetClass: 'ETF', currency: 'EUR' });
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: pea, amount: '3000', occurredAt: '2026-02-01T09:00:00Z' });
    await recordInvestmentOperation(ctx, { kind: 'BUY', accountId: pea, assetId: etf, quantity: '5', price: '400', fees: '2', occurredAt: '2026-02-02T09:00:00Z' });
    await recordInvestmentOperation(ctx, { kind: 'BUY', accountId: pea, assetId: etf, quantity: '5', price: '440', fees: '2', occurredAt: '2026-05-02T09:00:00Z' });
    await recordInvestmentOperation(ctx, { kind: 'SELL', accountId: pea, assetId: etf, quantity: '2', price: '450', fees: '1', occurredAt: '2026-08-02T09:00:00Z' });
    await setPrice(ctx, { assetId: etf, date: '2026-11-13', price: '460' });
    await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: peg, amount: '700', occurredAt: '2026-10-31T09:00:00Z' });
    await createSnapshot(ctx, { accountId: peg, at: '2026-11-01T09:00:00Z', marketValue: '11600' });

    const pc = await loadPortfolio(h.db);
    const pv = valuePortfolio(pc, ctx.now);
    const o = investmentsOverview(pc, pv);
    const cw8 = o.holdings.find((x) => x.symbol === 'CW8')!;
    // PMP = (2002 + 2202) / 10 = 420.4 ; 8 left → cost 3363.2 ; sale: 899 − 840.8 = 58.2
    expect(cw8.quantity).toBe('8');
    expect(cw8.averageCost).toBe('420.4');
    expect(cw8.realizedBase).toBe('58.2');
    expect(cw8.marketValue.value).toBe('3680');
    expect(cw8.unrealized.value).toBe('316.8');
    const plan = o.plans.find((p) => p.name === 'PEG')!;
    expect(plan.value.value).toBe('11600');
    expect(plan.contributed).toBe('700');
    // PEA cash left: 3000 − 2002 − 2202 + 899 = −305 → the PEA cash is negative (more bought than deposited)
    expect(o.allocation.map((a) => a.key)).toContain('ETF');
    expect(o.performance.contributions).toBe('3700');
  });
});
