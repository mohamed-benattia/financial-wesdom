import { balancesOf } from '@fcc/engine';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { instruments, transactions } from '@/server/db/schema';
import { loadLedger } from '@/server/ledger/repository';
import { createAccount } from '@/server/services/accounts';
import type { ServiceContext } from '@/server/services/context';
import { recordOperation } from '@/server/services/ledger';
import { type PositionInput, createPosition, deletePosition, updatePosition } from '@/server/services/trading';
import { loadPortfolio } from '@/server/queries/portfolio';
import { loadTrading, tradingOverview } from '@/server/queries/trading';
import { testDb } from './support/db';

let h: DbHandle;
let ctx: ServiceContext;
let broker: string;
let bank: string;
let gold: string;

beforeAll(async () => {
  h = await testDb();
  ctx = { db: h.db, userId: null, now: new Date('2026-11-20T12:00:00Z') };
  bank = (await createAccount(ctx, { name: 'Bank', type: 'BANK', currency: 'EUR', opening: { amount: '5000', at: '2026-11-01T00:00:00Z' } })).id;
  broker = (await createAccount(ctx, { name: 'Broker', type: 'CFD_BROKER', currency: 'EUR' })).id;
  gold = (await h.db.select().from(instruments).where(eq(instruments.symbol, 'XAUUSD')))[0]!.id;
  await recordOperation(ctx, { kind: 'TRANSFER', fromAccountId: bank, toAccountId: broker, amount: '1000', occurredAt: '2026-11-02T08:00:00Z' });
});
afterAll(async () => {
  await h?.close();
});

const position = (overrides: Partial<PositionInput> = {}): PositionInput => ({
  accountId: broker,
  instrumentId: gold,
  direction: 'BUY' as const,
  stopLoss: '1990',
  takeProfit: '2030',
  idea: { strategyName: 'Breakout', session: 'London', signalSource: 'SELF' as const, plannedRisk: '100', bias: 'LONG' as const },
  fills: [
    { side: 'OPEN' as const, at: '2026-11-03T09:00:00Z', volume: '0.2', price: '2000', commission: '-3.5' },
    { side: 'CLOSE' as const, at: '2026-11-03T10:00:00Z', volume: '0.1', price: '2005', pnl: '50' },
    { side: 'CLOSE' as const, at: '2026-11-04T08:00:00Z', volume: '0.1', price: '1998', pnl: '-20', swap: '-1.2' },
  ],
  ...overrides,
});

describe('trade journal → ledger', () => {
  let id: string;

  it('a position with partial closes posts one ledger entry per fill with financial effect', async () => {
    id = await createPosition(ctx, position());
    const ledger = await loadLedger(h.db, { accountIds: [broker] });
    const generated = ledger.filter((t) => t.meta.fillId);
    expect(generated).toHaveLength(3);
    expect(balancesOf(ledger, broker).cash.get('EUR').toFixed()).toBe('1025.3'); // 1000 + 50 − 20 − 3.5 − 1.2
  });

  it('the overview attributes everything correctly', async () => {
    const pc = await loadPortfolio(h.db);
    const o = tradingOverview(pc, await loadTrading(h.db), [broker], ctx.now);
    expect(o.capital.deposits).toBe('1000');
    expect(o.capital.realized.grossPnl).toBe('30');
    expect(o.capital.realized.commissions).toBe('-3.5');
    expect(o.capital.realized.swaps).toBe('-1.2');
    expect(o.capital.netTradingPerformance.value).toBe('25.3');
    expect(o.stats.count).toBe(1);
    expect(o.stats.wins).toBe(1);
    expect(o.units[0]!.rMultiple).toBe('0.253');
    expect(o.units[0]!.strategy).toBe('Breakout');
    expect(o.capital.unrealized.quality.status).toBe('OK'); // flat: known from the trade journal
  });

  it('editing a fill re-posts the generated entries (old ones voided, history kept)', async () => {
    const p = position();
    p.fills = p.fills.map((f, i) => (i === 2 ? { ...f, pnl: '-40' } : f));
    await updatePosition(ctx, id, p);
    const ledger = await loadLedger(h.db, { accountIds: [broker] });
    expect(ledger.filter((t) => t.meta.fillId)).toHaveLength(3);
    expect(balancesOf(ledger, broker).cash.get('EUR').toFixed()).toBe('1005.3');
    const voided = await h.db.select().from(transactions).where(eq(transactions.source, 'SYSTEM'));
    expect(voided.filter((t) => t.deletedAt)).toHaveLength(3);
  });

  it('an open position makes floating P&L unknown until a snapshot is recorded', async () => {
    await createPosition(ctx, position({ fills: [{ side: 'OPEN', at: '2026-11-19T09:00:00Z', volume: '0.1', price: '2010' }] }));
    const pc = await loadPortfolio(h.db);
    const o = tradingOverview(pc, await loadTrading(h.db), [broker], ctx.now);
    expect(o.capital.unrealized.value).toBeNull();
    expect(o.stats.open).toBe(1);
  });

  it('deleting a position voids its entries', async () => {
    await deletePosition(ctx, id);
    const ledger = await loadLedger(h.db, { accountIds: [broker] });
    expect(balancesOf(ledger, broker).cash.get('EUR').toFixed()).toBe('1000');
  });

  it('validates executions', async () => {
    await expect(createPosition(ctx, position({ fills: [{ side: 'CLOSE', at: '2026-11-03T10:00:00Z', volume: '0.1', price: '2005', pnl: '5' }] }))).rejects.toThrow(/opening execution/);
    await expect(
      createPosition(ctx, position({ fills: [{ side: 'OPEN', at: '2026-11-03T10:00:00Z', volume: '0.1', price: '2000' }, { side: 'CLOSE', at: '2026-11-03T09:00:00Z', volume: '0.1', price: '2005', pnl: '5' }] })),
    ).rejects.toThrow(/before the position is opened/);
    await expect(
      createPosition(ctx, position({ fills: [{ side: 'OPEN', at: '2026-11-03T09:00:00Z', volume: '0.1', price: '2000' }, { side: 'CLOSE', at: '2026-11-03T10:00:00Z', volume: '0.2', price: '2005', pnl: '5' }] })),
    ).rejects.toThrow(/exceeds opened/);
    await expect(createPosition(ctx, position({ accountId: bank }))).rejects.toThrow(/not a trading account/);
  });
});
