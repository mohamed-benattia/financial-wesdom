/**
 * Regression tests for the independent adversarial review of the engine (2026-11-14).
 * Each block reproduces a confirmed defect (H = high, M = medium, L = low) and pins the fix.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { AccountInfo } from '../src/accounts/types';
import { type BudgetPlanLine, type CategoryNode, computeBudget } from '../src/budget/budget';
import { occurrences, type RecurringRule } from '../src/budget/recurring';
import { ZERO, dec, parseDecimal } from '../src/core/decimal';
import { instantFromZoned } from '../src/core/dates';
import { valued } from '../src/core/quality';
import { FxTable } from '../src/fx/fx-table';
import { computeGoals, type GoalInput } from '../src/goals/goals';
import { positionKey, replayPositions } from '../src/investments/lots';
import { PriceTable, valueAccount } from '../src/investments/valuation';
import * as f from '../src/ledger/factories';
import { scopeEffects } from '../src/ledger/flows';
import type { LedgerTransaction } from '../src/ledger/types';
import { computeNetWorth, decomposeNetWorthChange } from '../src/networth/networth';
import { tradingCapital } from '../src/trading/capital';
import { at, d, expectDec } from './helpers';

const TZ = 'Europe/Paris';
const fx = new FxTable();
const P = new PriceTable();
const o = { baseCurrency: 'EUR', timeZone: TZ };
const dep = (a: string, n: number, c = 'EUR', id = 'd'): LedgerTransaction =>
  f.externalTransfer({ id, occurredAt: at('2026-11-01'), accountId: a, categoryId: 'ext', currency: c, amount: d(n), direction: 'IN' });
const acct = (x: Partial<AccountInfo>): AccountInfo => ({
  id: 'a',
  name: 'A',
  type: 'BANK',
  currency: 'EUR',
  reportingClass: 'LIQUIDITY',
  valuationMode: 'LEDGER',
  includeInNetWorth: true,
  costMethod: 'AVERAGE_COST',
  isTrading: false,
  ...x,
});
const va = (account: AccountInfo, transactions: LedgerTransaction[], x: Partial<Parameters<typeof valueAccount>[0]> = {}) =>
  valueAccount({ account, transactions, positions: [], prices: P, fx, timeZone: TZ, baseCurrency: 'EUR', snapshots: [], at: at('2026-11-14'), ...x });
const capital = (accountId: string, transactions: LedgerTransaction[], x: Partial<Parameters<typeof tradingCapital>[0]> = {}) =>
  tradingCapital({ accountIds: [accountId], transactions, snapshots: [], currency: 'EUR', baseCurrency: 'EUR', fx, timeZone: TZ, asOf: at('2026-11-14'), ...x });

describe('H1 — snapshots missing balance/credit never turn deposits or bonus into profit', () => {
  it('equity-only snapshot uses the ledger balance', () => {
    const c = acct({ id: 'c', isTrading: true });
    const snaps = [{ accountId: 'c', at: at('2026-11-13'), currency: 'EUR', equity: d(1050) }];
    const v = va(c, [dep('c', 1000)], { hasOpenPositions: true, snapshots: snaps });
    expectDec(v.personalValueBase.value, 1050);
    expect(v.personalValueBase.quality.issues.map((i) => i.code)).toContain('SNAPSHOT_BALANCE_FROM_LEDGER');
    const s = capital('c', [dep('c', 1000)], { snapshots: snaps, openPositionsAt: () => true });
    expectDec(s.netTradingPerformance.value, 50);
  });

  it('snapshot without credit uses the ledger credit', () => {
    const c = acct({ id: 'c', isTrading: true });
    const txs = [dep('c', 1000), f.bonusCredit({ id: 'b', occurredAt: at('2026-11-02'), accountId: 'c', bonusCategoryId: 'bonus', currency: 'EUR', amount: d(500) })];
    const snaps = [{ accountId: 'c', at: at('2026-11-13'), currency: 'EUR', balance: d(1000), equity: d(1520) }];
    const v = va(c, txs, { hasOpenPositions: true, snapshots: snaps });
    expectDec(v.personalValueBase.value, 1020);
    expectDec(v.equityWithCreditBase.value, 1520);
    const s = capital('c', txs, { snapshots: snaps, openPositionsAt: () => true });
    expectDec(s.netTradingPerformance.value, 20);
  });
});

describe('H2 — same-instant buy and sell (date-only imports)', () => {
  it('replays the acquisition before the disposal regardless of ids', () => {
    const t = at('2026-11-03');
    const txs = [
      f.buy({ id: 'zz', occurredAt: t, accountId: 'p', assetId: 'X', quantity: d(10), price: d(100), currency: 'EUR' }),
      f.sell({ id: 'aa', occurredAt: t, accountId: 'p', assetId: 'X', quantity: d(10), price: d(110), currency: 'EUR' }),
    ];
    const pos = replayPositions(txs, o).get(positionKey('p', 'X'))!;
    expectDec(pos.realized, 100);
    expectDec(pos.quantity, 0);
    expect(pos.status).toBe('OK');
    const pea = acct({ id: 'p', type: 'PEA', reportingClass: 'LONG_TERM', valuationMode: 'HOLDINGS' });
    const v = va(pea, [dep('p', 1000), ...txs], { positions: [...replayPositions(txs, o).values()] });
    expectDec(v.personalValueBase.value, 1100);
  });
});

describe('H3 — missing FX or price is never a silent zero', () => {
  it('a fully invested PEA without a price is MISSING, not 0', () => {
    const pea = acct({ id: 'p', type: 'PEA', reportingClass: 'LONG_TERM', valuationMode: 'HOLDINGS' });
    const txs = [dep('p', 5000), f.buy({ id: 'b', occurredAt: at('2026-11-02'), accountId: 'p', assetId: 'ETF', quantity: d(50), price: d(100), currency: 'EUR' })];
    const v = va(pea, txs, { positions: [...replayPositions(txs, o).values()] });
    expect(v.personalValueBase.value).toBeNull();
    expect(v.personalValueBase.quality.status).toBe('MISSING');
  });

  it('a USD account without an FX rate is MISSING, and net worth says it excludes it', () => {
    const usd = acct({ id: 'u', currency: 'USD' });
    const eur = acct({ id: 'e' });
    const vu = va(usd, [dep('u', 1000, 'USD', 'd1')]);
    expect(vu.personalValueBase.value).toBeNull();
    const ve = va(eur, [dep('e', 300, 'EUR', 'd2')]);
    const nw = computeNetWorth([usd, eur], [vu, ve]);
    expectDec(nw.total.value, 300);
    expect(nw.total.quality.status).toBe('ESTIMATED');
    expect(nw.total.quality.issues.map((i) => i.code)).toContain('PARTIAL_TOTAL');
  });

  it('trading capital reported in EUR from USD flows without FX is MISSING', () => {
    const txs = [
      dep('c', 1000, 'USD'),
      f.tradeResult({ id: 'p', occurredAt: at('2026-11-05'), accountId: 'c', currency: 'USD', grossPnl: d(100), pnlCategoryId: 'pnl', commissionCategoryId: 'com', swapCategoryId: 'swap' })!,
    ];
    const s = capital('c', txs, { openPositionsAt: () => false });
    expect(s.personalEquity.value).toBeNull();
    expect(s.netTradingPerformance.value).toBeNull();
    expect(s.quality.status).not.toBe('OK');
  });

  it('net worth change: an unconvertible salary leaves the residual unknown', () => {
    const salary = f.income({ id: 's', occurredAt: at('2026-11-27'), accountId: 'u', categoryId: 'sal', currency: 'USD', amount: d(3000) });
    const effects = scopeEffects([salary], new Set(['u']), o);
    const change = decomposeNetWorthChange(valued(ZERO), valued(d(2700)), effects, { baseCurrency: 'EUR', fx, timeZone: TZ });
    expect(change.marketAndValuation.value).toBeNull();
    expectDec(change.income, 0);
    expect(change.quality.issues.map((i) => i.code)).toContain('UNCONVERTIBLE_FLOWS');
  });

  const cats: CategoryNode[] = [{ id: 'food', parentId: null, name: 'Food', nature: 'EXPENSE' }];
  const plan = (lines: BudgetPlanLine[]) => ({ month: '2026-11', timeZone: TZ, baseCurrency: 'EUR', categories: cats, fx, today: '2026-12-05', plan: lines });

  it('budget: a USD expense without FX makes the line MISSING', () => {
    const r = computeBudget({
      ...plan([{ id: 'e', kind: 'EXPENSE', label: 'Food', categoryId: 'food', planned: d(1000) }]),
      transactions: [f.expense({ id: 'x', occurredAt: at('2026-11-10'), accountId: 'u', categoryId: 'food', currency: 'USD', amount: d(900) })],
    });
    expect(r.expenses.lines[0]!.actual.value).toBeNull();
    expect(r.expenses.lines[0]!.status).toBe('NO_DATA');
  });

  it('budget: a EUR → USD savings transfer uses the executed rate (no FX table needed)', () => {
    const r = computeBudget({
      ...plan([{ id: 's', kind: 'SAVINGS', label: 'USD savings', accountId: 'u', planned: d(1000) }]),
      transactions: [f.transfer({ id: 't', occurredAt: at('2026-11-10'), fromAccountId: 'b', toAccountId: 'u', currency: 'EUR', amount: d(1000), toCurrency: 'USD', toAmount: d(1085), baseCurrency: 'EUR' })],
    });
    expectDec(r.savings.actual.value, 1000);
  });
});

describe('M1 — opening balances are not monthly savings', () => {
  it('only the November transfer counts', () => {
    const r = computeBudget({
      month: '2026-11',
      timeZone: TZ,
      baseCurrency: 'EUR',
      categories: [],
      fx,
      today: '2026-12-05',
      plan: [{ id: 's', kind: 'SAVINGS', label: 'Livret A', accountId: 'liv', planned: d(500) }],
      transactions: [
        f.openingBalance({ id: 'o', occurredAt: at('2026-10-31T23:00:00Z'), accountId: 'liv', currency: 'EUR', amount: d(750), openingCategoryId: 'op' }),
        f.transfer({ id: 't', occurredAt: at('2026-11-10'), fromAccountId: 'b', toAccountId: 'liv', currency: 'EUR', amount: d(500) }),
      ],
    });
    expectDec(r.savings.actual.value, 500);
  });
});

describe('M2 — unplanned income and expenses of one top-level category stay separate', () => {
  it('Airbnb revenue and Airbnb costs', () => {
    const categories: CategoryNode[] = [
      { id: 'airbnb', parentId: null, name: 'Airbnb', nature: 'INCOME' },
      { id: 'airbnb-rev', parentId: 'airbnb', name: 'Revenue', nature: 'INCOME' },
      { id: 'airbnb-cost', parentId: 'airbnb', name: 'Costs', nature: 'EXPENSE' },
      { id: 'salary', parentId: null, name: 'Salary', nature: 'INCOME' },
      { id: 'rent', parentId: null, name: 'Rent', nature: 'EXPENSE' },
    ];
    const r = computeBudget({
      month: '2026-11',
      timeZone: TZ,
      baseCurrency: 'EUR',
      categories,
      fx,
      today: '2026-12-05',
      plan: [
        { id: 'i', kind: 'INCOME', label: 'Salary', categoryId: 'salary', planned: d(2550) },
        { id: 'e', kind: 'EXPENSE', label: 'Rent', categoryId: 'rent', planned: d(805) },
      ],
      transactions: [
        f.income({ id: '1', occurredAt: at('2026-11-27'), accountId: 'b', categoryId: 'salary', currency: 'EUR', amount: d(2550) }),
        f.expense({ id: '2', occurredAt: at('2026-11-05'), accountId: 'b', categoryId: 'rent', currency: 'EUR', amount: d(805) }),
        f.income({ id: '3', occurredAt: at('2026-11-12'), accountId: 'b', categoryId: 'airbnb-rev', currency: 'EUR', amount: d(1300) }),
        f.expense({ id: '4', occurredAt: at('2026-11-13'), accountId: 'b', categoryId: 'airbnb-cost', currency: 'EUR', amount: d(65) }),
      ],
    });
    expectDec(r.income.actual.value, 3850);
    expectDec(r.expenses.actual.value, 870);
    expectDec(r.remaining.actual.value, 2980);
    expect(r.unplanned.map((u) => [u.side, u.actual.toFixed()]).sort()).toEqual([
      ['EXPENSE', '65'],
      ['INCOME', '1300'],
    ]);
  });
});

describe('M3 — SNAPSHOT-mode accounts include units bought or opened', () => {
  const peg = acct({ id: 'peg', type: 'EMPLOYEE_SAVINGS', reportingClass: 'LONG_TERM', valuationMode: 'SNAPSHOT' });
  it('opening position without statement = book value', () => {
    const v = va(peg, [f.openingPosition({ id: 'o', occurredAt: at('2026-11-01'), accountId: 'peg', assetId: 'F', quantity: d(100), currency: 'EUR', openingValue: d(11600), openingCategoryId: 'op' })]);
    expectDec(v.personalValueBase.value, 11600);
  });
  it('statement + later contribution invested in fund units', () => {
    const txs = [
      f.transfer({ id: 'c', occurredAt: at('2026-11-05'), fromAccountId: 'bank', toAccountId: 'peg', currency: 'EUR', amount: d(500) }),
      f.buy({ id: 'b', occurredAt: at('2026-11-06'), accountId: 'peg', assetId: 'F', quantity: d(4), price: d(125), currency: 'EUR' }),
    ];
    const v = va(peg, txs, { snapshots: [{ accountId: 'peg', at: at('2026-11-01'), currency: 'EUR', marketValue: d(11600) }] });
    expectDec(v.personalValueBase.value, 12100);
  });
});

describe('M4 — splits and fee transfers scale lots exactly', () => {
  it('1-for-3 reverse split then selling everything', () => {
    const pos = replayPositions(
      [
        f.buy({ id: 'b', occurredAt: at('2026-01-01'), accountId: 'A', assetId: 'X', quantity: d(300), price: d(10), currency: 'EUR' }),
        f.split({ id: 's', occurredAt: at('2026-02-01'), accountId: 'A', assetId: 'X', quantityDelta: d(-200), currency: 'EUR' }),
        f.sell({ id: 'x', occurredAt: at('2026-03-01'), accountId: 'A', assetId: 'X', quantity: d(100), price: d(40), currency: 'EUR' }),
      ],
      o,
    ).get(positionKey('A', 'X'))!;
    expect(pos.status).toBe('OK');
    expect(pos.quantity.isZero()).toBe(true);
    expect(pos.lots).toHaveLength(0);
    expectDec(pos.realized, 1000);
  });

  it('FIFO lots after any n:m split still sum exactly and sell out cleanly (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 999 }), { minLength: 1, maxLength: 5 }), fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 9 }), (lots, num, den) => {
        const txs: LedgerTransaction[] = lots.map((q, i) => f.buy({ id: `b${i}`, occurredAt: new Date(Date.UTC(2026, 0, 1 + i)), accountId: 'A', assetId: 'X', quantity: d(q), price: d(10), currency: 'EUR' }));
        const total = lots.reduce((a, b) => a + b, 0);
        const newTotal = dec(total).times(num).div(den);
        if (newTotal.equals(total)) return;
        txs.push(f.split({ id: 's', occurredAt: at('2026-02-01'), accountId: 'A', assetId: 'X', quantityDelta: newTotal.minus(total), currency: 'EUR' }));
        txs.push(f.sell({ id: 'x', occurredAt: at('2026-03-01'), accountId: 'A', assetId: 'X', quantity: newTotal, price: d(5), currency: 'EUR' }));
        const pos = replayPositions(txs, { ...o, methodFor: () => 'FIFO' }).get(positionKey('A', 'X'))!;
        expect(pos.status).toBe('OK');
        expect(pos.lots).toHaveLength(0);
        expect(pos.cost.isZero()).toBe(true);
      }),
    );
  });

  it('a transfer with a network fee in kind keeps all cost on the units received', () => {
    const positions = replayPositions(
      [
        f.buy({ id: 'b', occurredAt: at('2026-01-01'), accountId: 'E', assetId: 'BTC', quantity: d(3), price: d(100), currency: 'EUR' }),
        f.assetTransfer({ id: 't', occurredAt: at('2026-01-02'), fromAccountId: 'E', toAccountId: 'W', assetId: 'BTC', quantitySent: d(3), quantityReceived: d(1), marketValue: d(100), currency: 'EUR' }),
      ],
      o,
    );
    const w = positions.get(positionKey('W', 'BTC'))!;
    expectDec(w.quantity, 1);
    expectDec(w.cost, 300);
    expect(w.status).toBe('OK');
  });
});

describe('M5 — transferred lots keep their original cost currency', () => {
  it('EUR cost stays EUR even if the transfer line is labelled USD', () => {
    const positions = replayPositions(
      [
        f.buy({ id: 'b', occurredAt: at('2026-01-01'), accountId: 'E', assetId: 'BTC', quantity: d(1), price: d(1000), currency: 'EUR' }),
        f.assetTransfer({ id: 't', occurredAt: at('2026-01-02'), fromAccountId: 'E', toAccountId: 'W', assetId: 'BTC', quantitySent: d(1), marketValue: d(1100), currency: 'USD' }),
      ],
      o,
    );
    expect(positions.get(positionKey('W', 'BTC'))!.currency).toBe('EUR');
  });
});

describe('M6 — accounts archived later still count in historical net worth', () => {
  it('archived on Dec 15, valued on Nov 14', () => {
    const a = acct({ archivedAt: at('2026-12-15') });
    expectDec(computeNetWorth([a], [va(a, [dep('a', 1000)])]).total.value, 1000);
    const archivedBefore = acct({ archivedAt: at('2026-11-01') });
    expectDec(computeNetWorth([archivedBefore], [va(archivedBefore, [dep('a', 1000)])]).total.value, 0);
  });
});

describe('M7 — a trade whose gross exactly offsets costs stays in the statistics', () => {
  it('commissions and gross P&L are complete', () => {
    const t = (id: string, gross: number, commission: number) =>
      f.tradeResult({ id, occurredAt: at('2026-11-05'), accountId: 'c', currency: 'EUR', grossPnl: d(gross), commission: d(commission), pnlCategoryId: 'pnl', commissionCategoryId: 'com', swapCategoryId: 'swap' })!;
    const s = capital('c', [dep('c', 1000), t('t1', 7, -7), t('t2', 50, -7)], { openPositionsAt: () => false });
    expectDec(s.realized.commissions, -14);
    expectDec(s.realized.grossPnl, 57);
    expectDec(s.balance, 1043);
  });
});

describe('Low-severity findings', () => {
  it('unknown open-position status without snapshot → ASSUMED_FLAT, not OK', () => {
    const v = va(acct({ id: 'c', isTrading: true }), [dep('c', 1000)]);
    expectDec(v.personalValueBase.value, 1000);
    expect(v.personalValueBase.quality.issues.map((i) => i.code)).toContain('ASSUMED_FLAT');
  });

  it('a six-month-old floating P&L is STALE', () => {
    const s = capital('c', [dep('c', 1000)], { snapshots: [{ accountId: 'c', at: at('2026-05-01'), currency: 'EUR', balance: d(1000), equity: d(800) }], openPositionsAt: () => true });
    expect(s.unrealized.quality.issues.map((i) => i.code)).toContain('OPEN_PNL_STALE');
  });

  const goal = (x: Partial<GoalInput>): GoalInput => ({ id: 'g', parentId: null, name: 'G', targetAmount: d(1000), currency: 'EUR', targetDate: '2027-06-01', priority: 1, monthlyTarget: null, status: 'ACTIVE', ...x });

  it('goal with an unknown current value → UNKNOWN, not BEHIND', () => {
    const r = computeGoals({ goals: [goal({})], allocations: [{ goalId: 'g', accountId: 'a', mode: 'PERCENT', value: d(100) }], accountValues: new Map([['a', { value: null, quality: { status: 'MISSING', issues: [] } }]]), monthlyContributions: new Map(), asOf: '2026-11-14' });
    expect(r.goals[0]!.status).toBe('UNKNOWN');
  });

  it('over-allocated accounts do not double the contribution pace', () => {
    const r = computeGoals({
      goals: [goal({ id: 'g1', targetAmount: d(100000) }), goal({ id: 'g2', targetAmount: d(100000) })],
      allocations: [
        { goalId: 'g1', accountId: 'a', mode: 'PERCENT', value: d(100) },
        { goalId: 'g2', accountId: 'a', mode: 'PERCENT', value: d(100) },
      ],
      accountValues: new Map([['a', valued(d(1000))]]),
      monthlyContributions: new Map([['a', [d(500), d(500)]]]),
      asOf: '2026-11-14',
    });
    expectDec(r.goals[0]!.pace.monthly, 250);
    expectDec(r.goals[1]!.pace.monthly, 250);
  });

  it('archived goals release their allocation; active children of archived parents stay visible', () => {
    const r = computeGoals({
      goals: [goal({ id: 'old', status: 'ARCHIVED' }), goal({ id: 'child', parentId: 'old' })],
      allocations: [{ goalId: 'old', accountId: 'a', mode: 'AMOUNT', value: d(750) }],
      accountValues: new Map([['a', valued(d(1000))]]),
      monthlyContributions: new Map(),
      asOf: '2026-11-14',
    });
    expectDec(r.unallocated.get('a')!.value, 1000);
    expect(r.goals.map((g) => g.goal.id)).toEqual(['child']);
  });

  it('historical cost basis without FX is MISSING; selling that lot restores a known base cost', () => {
    const txs = [
      f.openingPosition({ id: 'o', occurredAt: at('2026-01-01'), accountId: 'A', assetId: 'GEHC', quantity: d(10), currency: 'USD', openingValue: d(800), costBasis: d(700), openingCategoryId: 'op' }),
    ];
    const pos = replayPositions(txs, o).get(positionKey('A', 'GEHC'))!;
    expect(pos.status).toBe('MISSING');
    expect(pos.costBase).toBeNull();
    const fxUsd = new FxTable([{ date: '2026-01-01', base: 'EUR', quote: 'USD', rate: d('1.25') }]);
    const later = replayPositions(
      [
        ...txs,
        f.buy({ id: 'b', occurredAt: at('2026-02-01'), accountId: 'A', assetId: 'GEHC', quantity: d(5), price: d(80), currency: 'USD' }),
      ],
      { ...o, methodFor: () => 'FIFO' },
    ).get(positionKey('A', 'GEHC'))!;
    expect(later.costBase).toBeNull(); // first lot still unknown in EUR
    const sold = replayPositions(
      [
        ...txs,
        f.buy({ id: 'b', occurredAt: at('2026-02-01'), accountId: 'A', assetId: 'GEHC', quantity: d(5), price: d(80), currency: 'USD' }),
        f.sell({ id: 's', occurredAt: at('2026-03-01'), accountId: 'A', assetId: 'GEHC', quantity: d(10), price: d(90), currency: 'USD' }),
      ],
      { ...o, fx: fxUsd, methodFor: () => 'FIFO' },
    ).get(positionKey('A', 'GEHC'))!;
    expect(sold.costBase).not.toBeNull(); // only the bought lot remains, with a known EUR cost
    expectDec(sold.costBase, 320); // 400 USD / 1.25
  });

  it('cyclic category parents cannot hang the budget', () => {
    const r = computeBudget({
      month: '2026-11',
      timeZone: TZ,
      baseCurrency: 'EUR',
      fx,
      today: '2026-12-05',
      categories: [
        { id: 'x', parentId: 'y', name: 'X', nature: 'EXPENSE' },
        { id: 'y', parentId: 'x', name: 'Y', nature: 'EXPENSE' },
      ],
      plan: [],
      transactions: [f.expense({ id: 'e', occurredAt: at('2026-11-10'), accountId: 'b', categoryId: 'x', currency: 'EUR', amount: d(10) })],
    });
    expect(r.unplanned).toHaveLength(1);
  });

  it('recurring rules reject impossible weekdays and days of month', () => {
    const rule: RecurringRule = { id: 'r', name: 'r', kind: 'EXPENSE', amount: d(1), currency: 'EUR', accountId: 'a', frequency: 'WEEKLY', weekday: 0, startDate: '2026-11-01', active: true };
    expect(() => occurrences(rule, '2026-11-01', '2026-12-31')).toThrow(/weekday/);
    expect(() => occurrences({ ...rule, frequency: 'MONTHLY', weekday: null, dayOfMonth: 0 }, '2026-11-01', '2026-12-31')).toThrow(/day of month/);
  });

  it('parseDecimal rejects invalid digit grouping', () => {
    expect(() => parseDecimal('1,5', { decimalSeparator: '.' })).toThrow(/grouping/);
    expectDec(parseDecimal('1,500', { decimalSeparator: '.' }), 1500);
    expectDec(parseDecimal('12,345,678.9', { decimalSeparator: '.' }), '12345678.9');
  });

  it('ambiguous DST wall time resolves to the earlier instant', () => {
    // Paris, 25 Oct 2026: 02:30 happens at 00:30Z (CEST) and again at 01:30Z (CET).
    expect(instantFromZoned('2026-10-25', { hour: 2, minute: 30 }, TZ).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    // Non-existent time (29 Mar 2026, 02:30 skipped) uses the pre-transition offset.
    expect(instantFromZoned('2026-03-29', { hour: 2, minute: 30 }, TZ).toISOString()).toBe('2026-03-29T01:30:00.000Z');
  });
});

describe('UI smoke finding — same-instant deposit and trading result', () => {
  it('the deposit is in the account before the result (TWR −8.5 %, not 0 %)', () => {
    const t = at('2026-11-14T16:05:00Z');
    const txs = [
      // ids chosen so that id order alone would put the result first
      f.adjustment({ id: 'a-result', occurredAt: t, accountId: 'c', balance: 'CASH', currency: 'EUR', amount: d('-42.5'), categoryId: 'adj', adjustmentClass: 'PERFORMANCE' }),
      f.transfer({ id: 'z-deposit', occurredAt: t, fromAccountId: 'bank', toAccountId: 'c', currency: 'EUR', amount: d(500), type: 'DEPOSIT' }),
    ];
    const s = capital('c', txs, { openPositionsAt: () => false, asOf: at('2026-11-15') });
    expectDec(s.performance.twr.value, '-0.085');
    expect(s.performance.twr.quality.status).toBe('OK');
    expectDec(s.balance, '457.5');
  });

  it('a same-instant withdrawal comes after the result', () => {
    const t = at('2026-11-14T16:05:00Z');
    const txs = [
      f.transfer({ id: 'a-withdraw', occurredAt: t, fromAccountId: 'c', toAccountId: 'bank', currency: 'EUR', amount: d(100), type: 'WITHDRAWAL' }),
      f.adjustment({ id: 'b-result', occurredAt: t, accountId: 'c', balance: 'CASH', currency: 'EUR', amount: d(50), categoryId: 'adj', adjustmentClass: 'PERFORMANCE' }),
      f.transfer({ id: 'c-deposit', occurredAt: at('2026-11-14T10:00:00Z'), fromAccountId: 'bank', toAccountId: 'c', currency: 'EUR', amount: d(500), type: 'DEPOSIT' }),
    ];
    const s = capital('c', txs, { openPositionsAt: () => false, asOf: at('2026-11-15') });
    expectDec(s.performance.twr.value, '0.1'); // +50 on 500, then 100 withdrawn
  });
});
