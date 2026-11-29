import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { AccountInfo } from '../src/accounts/types';
import { ZERO, dec } from '../src/core/decimal';
import { FxTable } from '../src/fx/fx-table';
import * as f from '../src/ledger/factories';
import type { LedgerTransaction } from '../src/ledger/types';
import { type CostMethod, positionKey, replayPositions } from '../src/investments/lots';
import { PriceTable, price, valueAccount, valuePosition } from '../src/investments/valuation';
import { CAT, at, d, expectClose, expectDec } from './helpers';

const TZ = 'Europe/Paris';
const PEA = 'acc-pea';
const EXCH = 'acc-exchange';
const WALLET = 'acc-wallet';
const ETF = 'asset-etf';
const BTC = 'asset-btc';

const replay = (txs: LedgerTransaction[], method: CostMethod = 'AVERAGE_COST', fx?: FxTable) =>
  replayPositions(txs, { methodFor: () => method, baseCurrency: 'EUR', timeZone: TZ, ...(fx ? { fx } : {}) });

const buy = (n: number, qty: string | number, px: string | number, fees: string | number = 0, account = PEA, asset = ETF, currency = 'EUR') =>
  f.buy({ id: `b${n}`, occurredAt: at(`2026-01-${String(n).padStart(2, '0')}`), accountId: account, assetId: asset, quantity: d(qty), price: d(px), fees: d(fees), currency });
const sell = (n: number, qty: string | number, px: string | number, fees: string | number = 0, account = PEA, asset = ETF, currency = 'EUR') =>
  f.sell({ id: `s${n}`, occurredAt: at(`2026-02-${String(n).padStart(2, '0')}`), accountId: account, assetId: asset, quantity: d(qty), price: d(px), fees: d(fees), currency });

describe('average cost (PMP)', () => {
  const txs = [buy(1, 10, 100, 5), buy(2, 10, 130, 5), sell(3, 5, 150, 2)];
  const p = replay(txs).get(positionKey(PEA, ETF))!;

  it('weights purchases including capitalised fees', () => {
    // (1005 + 1305) / 20 = 115.5
    const afterBuys = replay(txs.slice(0, 2)).get(positionKey(PEA, ETF))!;
    expectDec(afterBuys.averageCost, '115.5');
    expectDec(afterBuys.cost, 2310);
  });

  it('partial sale removes proportional cost; realised = net proceeds − cost', () => {
    expectDec(p.quantity, 15);
    expectDec(p.cost, '1732.5'); // 2310 − 5 × 115.5
    expectDec(p.averageCost, '115.5'); // unchanged by a sale
    expectDec(p.disposals[0]!.proceeds, 748); // 750 − 2
    expectDec(p.disposals[0]!.costRemoved, '577.5');
    expectDec(p.realized, '170.5');
    expectDec(p.feesPaid, 12);
  });

  it('selling everything leaves exactly zero cost, even with a repeating average', () => {
    const t = [buy(1, 3, 10), buy(2, 3, 11), buy(3, 3, 13), sell(4, 1, 20), sell(5, 8, 15)];
    const pos = replay(t).get(positionKey(PEA, ETF))!;
    expect(pos.quantity.isZero()).toBe(true);
    expect(pos.cost.isZero()).toBe(true);
    expectDec(pos.realized, dec(20 + 120).minus(102)); // proceeds − total cost
  });

  it('flags an oversell instead of creating negative holdings', () => {
    const pos = replay([buy(1, 2, 100), sell(2, 5, 110)]).get(positionKey(PEA, ETF))!;
    expect(pos.quantity.isZero()).toBe(true);
    expect(pos.status).toBe('MISSING');
    expect(pos.issues[0]!.code).toBe('OVERSELL');
    expectDec(pos.disposals[0]!.unmatchedQuantity, 3);
  });
});

describe('FIFO', () => {
  it('consumes the oldest lots first', () => {
    const pos = replay([buy(1, 10, 100), buy(2, 10, 130), sell(3, 15, 150)], 'FIFO').get(positionKey(PEA, ETF))!;
    // cost removed = 10×100 + 5×130 = 1650; proceeds 2250
    expectDec(pos.disposals[0]!.costRemoved, 1650);
    expectDec(pos.realized, 600);
    expect(pos.lots).toHaveLength(1);
    expectDec(pos.lots[0]!.quantity, 5);
    expectDec(pos.cost, 650);
  });

  it('PMP and FIFO agree once the position is fully closed', () => {
    const t = [buy(1, 10, 100), buy(2, 10, 130), sell(3, 15, 150), sell(4, 5, 90)];
    const avg = replay(t, 'AVERAGE_COST').get(positionKey(PEA, ETF))!;
    const fifo = replay(t, 'FIFO').get(positionKey(PEA, ETF))!;
    expectDec(avg.realized, fifo.realized);
  });
});

describe('transfers, splits, rewards, opening positions', () => {
  it('moving coins between own accounts keeps cost and dates; a network fee stays capitalised', () => {
    const txs = [
      buy(1, '0.5', 40000, 20, EXCH, BTC),
      f.assetTransfer({ id: 't1', occurredAt: at('2026-01-10'), fromAccountId: EXCH, toAccountId: WALLET, assetId: BTC, quantitySent: d('0.5'), quantityReceived: d('0.4999'), marketValue: d('21000'), currency: 'EUR' }),
    ];
    const positions = replay(txs, 'FIFO');
    const exch = positions.get(positionKey(EXCH, BTC))!;
    const wallet = positions.get(positionKey(WALLET, BTC))!;
    expect(exch.quantity.isZero()).toBe(true);
    expect(exch.realized.isZero()).toBe(true); // not a sale
    expectDec(wallet.quantity, '0.4999');
    expectDec(wallet.cost, 20020); // full cost carried
    expect(wallet.lots[0]!.acquiredAt.toISOString()).toBe(at('2026-01-01').toISOString());
  });

  it('a 2-for-1 split doubles units and keeps cost', () => {
    const txs = [buy(1, 10, 100), f.split({ id: 'sp', occurredAt: at('2026-01-15'), accountId: PEA, assetId: ETF, quantityDelta: d(10), currency: 'EUR' })];
    const pos = replay(txs).get(positionKey(PEA, ETF))!;
    expectDec(pos.quantity, 20);
    expectDec(pos.cost, 1000);
    expectDec(pos.averageCost, 50);
  });

  it('a staking reward is income at fair value, which becomes its cost basis', () => {
    const tx = f.reward({ id: 'rw', occurredAt: at('2026-03-01'), accountId: EXCH, assetId: 'asset-sol', quantity: d('0.1'), fairValue: d(15), currency: 'EUR', categoryId: CAT.interest });
    const pos = replay([tx]).get(positionKey(EXCH, 'asset-sol'))!;
    expectDec(pos.cost, 15);
    expect(tx.lines.find((l) => l.kind === 'CATEGORY')!.nature).toBe('INVESTMENT_INCOME');
  });

  it('an opening position can carry its historical cost basis (PRU) separately from opening value', () => {
    const tx = f.openingPosition({ id: 'op', occurredAt: at('2026-11-01'), accountId: PEA, assetId: ETF, quantity: d(40), currency: 'EUR', openingValue: d(5200), costBasis: d(4400), openingCategoryId: CAT.opening });
    const pos = replay([tx]).get(positionKey(PEA, ETF))!;
    expectDec(pos.cost, 4400);
    expectDec(pos.averageCost, 110);
  });
});

describe('multi-currency cost basis (USD shares, EUR investor)', () => {
  const fx = new FxTable([
    { date: '2026-01-01', base: 'EUR', quote: 'USD', rate: d('1.10') },
    { date: '2026-06-01', base: 'EUR', quote: 'USD', rate: d('1.25') },
  ]);
  const txs = [
    f.buy({ id: 'u1', occurredAt: at('2026-01-02'), accountId: 'acc-cto', assetId: 'asset-gehc', quantity: d(10), price: d(77), currency: 'USD' }),
    f.sell({ id: 'u2', occurredAt: at('2026-06-02'), accountId: 'acc-cto', assetId: 'asset-gehc', quantity: d(5), price: d(88), currency: 'USD' }),
  ];
  const pos = replay(txs, 'AVERAGE_COST', fx).get(positionKey('acc-cto', 'asset-gehc'))!;

  it('tracks cost in USD and in EUR at historical rates', () => {
    expectDec(pos.cost, 385); // remaining 5 × 77 USD
    expectDec(pos.costBase, 350); // 770 USD / 1.10 = 700 EUR, half remains
    expectDec(pos.realized, 55); // USD
    // EUR realised: proceeds 440 USD / 1.25 = 352 EUR − 350 EUR cost = 2 EUR (USD fell vs EUR)
    expectDec(pos.realizedBase, 2);
  });

  it('values the remaining position with today’s price and FX', () => {
    const prices = new PriceTable([price('asset-gehc', '2026-06-10', 90, 'USD')]);
    const v = valuePosition(pos, prices, fx, '2026-06-10', 'EUR');
    expectDec(v.marketValueLocal.value, 450);
    expectDec(v.marketValueBase.value, 360); // 450 / 1.25
    expectDec(v.unrealizedLocal.value, 65);
    expectDec(v.unrealizedBase.value, 10);
  });
});

describe('valuation data quality', () => {
  const fx = new FxTable();
  const pos = replay([buy(1, 10, 100)]).get(positionKey(PEA, ETF))!;

  it('missing price → MISSING, never zero', () => {
    const v = valuePosition(pos, new PriceTable(), fx, '2026-06-10', 'EUR');
    expect(v.marketValueBase.value).toBeNull();
    expect(v.marketValueBase.quality.issues[0]!.code).toBe('PRICE_MISSING');
  });

  it('old price → STALE but still used and flagged', () => {
    const v = valuePosition(pos, new PriceTable([price(ETF, '2026-05-01', 120, 'EUR')]), fx, '2026-06-10', 'EUR');
    expectDec(v.marketValueBase.value, 1200);
    expect(v.marketValueBase.quality.status).toBe('STALE');
  });

  it('a closed position needs no price', () => {
    const closed = replay([buy(1, 10, 100), sell(2, 10, 120)]).get(positionKey(PEA, ETF))!;
    const v = valuePosition(closed, new PriceTable(), fx, '2026-06-10', 'EUR');
    expectDec(v.marketValueBase.value, 0);
    expect(v.marketValueBase.quality.status).toBe('OK');
  });
});

describe('account valuation modes', () => {
  const fx = new FxTable();
  const base = { fx, timeZone: TZ, baseCurrency: 'EUR', prices: new PriceTable(), positions: [] };
  const peg: AccountInfo = { id: 'acc-peg', name: 'PEG', type: 'EMPLOYEE_SAVINGS', currency: 'EUR', reportingClass: 'LONG_TERM', valuationMode: 'SNAPSHOT', includeInNetWorth: true, costMethod: 'AVERAGE_COST', isTrading: false };
  const contributions = [
    f.transfer({ id: 'c1', occurredAt: at('2026-09-30'), fromAccountId: 'acc-bank', toAccountId: 'acc-peg', currency: 'EUR', amount: d(700) }),
    f.transfer({ id: 'c2', occurredAt: at('2026-10-31'), fromAccountId: 'acc-bank', toAccountId: 'acc-peg', currency: 'EUR', amount: d(700) }),
  ];

  it('SNAPSHOT: statement value rolled forward with later contributions, flagged ESTIMATED', () => {
    const v = valueAccount({
      ...base,
      account: peg,
      transactions: contributions,
      snapshots: [{ accountId: 'acc-peg', at: at('2026-10-15'), currency: 'EUR', marketValue: d(11600) }],
      at: at('2026-11-14'),
    });
    expectDec(v.personalValueBase.value, 12300);
    expect(v.personalValueBase.quality.status).toBe('ESTIMATED');
    expect(v.personalValueBase.quality.issues.map((i) => i.code)).toContain('ROLLED_FORWARD');
  });

  it('SNAPSHOT without any statement: book value, explicitly flagged', () => {
    const v = valueAccount({ ...base, account: peg, transactions: contributions, snapshots: [], at: at('2026-11-14') });
    expectDec(v.personalValueBase.value, 1400);
    expect(v.personalValueBase.quality.issues[0]!.code).toBe('NO_VALUATION_SNAPSHOT');
  });

  it('TRADING: credit excluded from personal value; open P&L from snapshot', () => {
    const cfd: AccountInfo = { ...peg, id: 'acc-cfd', name: 'CFD', type: 'CFD_BROKER', reportingClass: 'TRADING', valuationMode: 'LEDGER', isTrading: true };
    const txs = [
      f.externalTransfer({ id: 'd1', occurredAt: at('2026-11-01'), accountId: 'acc-cfd', categoryId: CAT.external, currency: 'EUR', amount: d(500), direction: 'IN' }),
      f.bonusCredit({ id: 'd2', occurredAt: at('2026-11-01T01:00:00Z'), accountId: 'acc-cfd', bonusCategoryId: CAT.bonus, currency: 'EUR', amount: d(100) }),
    ];
    const v = valueAccount({
      ...base,
      account: cfd,
      transactions: txs,
      snapshots: [{ accountId: 'acc-cfd', at: at('2026-11-14T10:00:00Z'), currency: 'EUR', balance: d(500), credit: d(100), equity: d(565) }],
      at: at('2026-11-14T10:30:00Z'),
      hasOpenPositions: true,
    });
    expectDec(v.openPnlBase.value, -35); // 565 − 500 − 100
    expectDec(v.personalValueBase.value, 465);
    expectDec(v.equityWithCreditBase.value, 565);
    expectDec(v.creditBase.value, 100);
  });

  it('TRADING with open positions and no snapshot: balance only, flagged', () => {
    const cfd: AccountInfo = { ...peg, id: 'acc-cfd', name: 'CFD', type: 'CFD_BROKER', reportingClass: 'TRADING', valuationMode: 'LEDGER', isTrading: true };
    const txs = [f.externalTransfer({ id: 'd1', occurredAt: at('2026-11-01'), accountId: 'acc-cfd', categoryId: CAT.external, currency: 'EUR', amount: d(500), direction: 'IN' })];
    const v = valueAccount({ ...base, account: cfd, transactions: txs, snapshots: [], at: at('2026-11-14'), hasOpenPositions: true });
    expectDec(v.personalValueBase.value, 500);
    expect(v.personalValueBase.quality.issues.map((i) => i.code)).toContain('EXCLUDES_OPEN_PNL');
  });
});

describe('identity (property): value − invested = realised + unrealised', () => {
  it.each(['AVERAGE_COST', 'FIFO'] as const)('%s', (method) => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.boolean(), fc.integer({ min: 1, max: 50 }), fc.integer({ min: 1, max: 100_000 }), fc.integer({ min: 0, max: 500 })), { minLength: 1, maxLength: 30 }),
        fc.integer({ min: 1, max: 100_000 }),
        (ops, finalPriceCents) => {
          const txs: LedgerTransaction[] = [
            f.externalTransfer({ id: 'dep', occurredAt: at('2025-12-31'), accountId: PEA, categoryId: CAT.external, currency: 'EUR', amount: d(10_000_000), direction: 'IN' }),
          ];
          let held = ZERO;
          ops.forEach(([isBuy, qty, pxCents, feeCents], i) => {
            const occurredAt = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000);
            const px = d(pxCents).div(100);
            const fee = d(feeCents).div(100);
            if (isBuy || held.isZero()) {
              txs.push(f.buy({ id: `o${i}`, occurredAt, accountId: PEA, assetId: ETF, quantity: d(qty), price: px, fees: fee, currency: 'EUR' }));
              held = held.plus(qty);
            } else {
              const q = dec(Math.min(qty, held.toNumber()));
              txs.push(f.sell({ id: `o${i}`, occurredAt, accountId: PEA, assetId: ETF, quantity: q, price: px, fees: fee, currency: 'EUR' }));
              held = held.minus(q);
            }
          });
          const pos = replay(txs, method).get(positionKey(PEA, ETF))!;
          const finalPx = d(finalPriceCents).div(100);
          const cash = txs.flatMap((t) => t.lines).filter((l) => l.kind === 'CASH').reduce((a, l) => a.plus(l.amount), ZERO);
          const value = cash.plus(pos.quantity.times(finalPx));
          const performance = value.minus(10_000_000);
          const unrealized = pos.quantity.times(finalPx).minus(pos.cost);
          expect(performance.minus(pos.realized.plus(unrealized)).abs().lessThan(dec('1e-25'))).toBe(true);
          expect(pos.status).toBe('OK');
        },
      ),
    );
  });
});

describe('dividends and fees are performance, not income/expense', () => {
  it('dividend with withholding tax', () => {
    const tx = f.investmentIncome({ id: 'dv', occurredAt: at('2026-04-01'), accountId: PEA, categoryId: CAT.dividends, currency: 'EUR', grossAmount: d(100), withholdingTax: d(12.8), withholdingCategoryId: CAT.withholding, kind: 'DIVIDEND' });
    const cashLine = tx.lines.find((l) => l.kind === 'CASH')!;
    expectClose(cashLine.amount, '87.2', '0');
    expect(tx.lines.filter((l) => l.kind === 'CATEGORY').map((l) => l.nature)).toEqual(['INVESTMENT_INCOME', 'INVESTMENT_COST']);
  });
});
