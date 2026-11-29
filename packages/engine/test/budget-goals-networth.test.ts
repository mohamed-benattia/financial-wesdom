import { describe, expect, it } from 'vitest';
import type { AccountInfo } from '../src/accounts/types';
import { ZERO, dec } from '../src/core/decimal';
import { valued } from '../src/core/quality';
import { FxTable } from '../src/fx/fx-table';
import { type BudgetPlanLine, type CategoryNode, computeBudget } from '../src/budget/budget';
import { forecastRecurring, occurrences, type RecurringRule } from '../src/budget/recurring';
import { computeGoals, type GoalInput } from '../src/goals/goals';
import * as f from '../src/ledger/factories';
import { scopeEffects } from '../src/ledger/flows';
import { PriceTable, valueAccount } from '../src/investments/valuation';
import { computeNetWorth, decomposeNetWorthChange } from '../src/networth/networth';
import { at, d, expectDec } from './helpers';

const TZ = 'Europe/Paris';
const fx = new FxTable();

// Categories mirroring the workbook (normalised)
const categories: CategoryNode[] = [
  { id: 'inc-salary', parentId: null, name: 'Salaire', nature: 'INCOME' },
  { id: 'inc-airbnb', parentId: null, name: 'Airbnb', nature: 'INCOME' },
  { id: 'inc-other', parentId: null, name: 'Autres revenus', nature: 'INCOME' },
  { id: 'exp-housing', parentId: null, name: 'Logement', nature: 'EXPENSE' },
  { id: 'exp-rent', parentId: 'exp-housing', name: 'Loyer', nature: 'EXPENSE' },
  { id: 'exp-charges', parentId: 'exp-housing', name: 'Charges', nature: 'EXPENSE' },
  { id: 'exp-groceries', parentId: null, name: 'Courses', nature: 'EXPENSE' },
  { id: 'exp-leisure', parentId: null, name: 'Restaurants / loisirs', nature: 'EXPENSE' },
  { id: 'exp-transport', parentId: null, name: 'Transport', nature: 'EXPENSE' },
  { id: 'exp-sport', parentId: null, name: 'Sport', nature: 'EXPENSE' },
  { id: 'exp-subs', parentId: null, name: 'Abonnements', nature: 'EXPENSE' },
  { id: 'exp-other', parentId: null, name: 'Autres', nature: 'EXPENSE' },
  { id: 'exp-travel', parentId: null, name: 'Voyages', nature: 'EXPENSE' },
];

const line = (id: string, kind: BudgetPlanLine['kind'], label: string, planned: number, ref: { categoryId?: string; accountId?: string }): BudgetPlanLine => ({ id, kind, label, planned: d(planned), ...ref });

// Oct-26 plan from the workbook
const octPlan: BudgetPlanLine[] = [
  line('i1', 'INCOME', 'Salaire', 2550, { categoryId: 'inc-salary' }),
  line('i2', 'INCOME', 'Airbnb', 836, { categoryId: 'inc-airbnb' }),
  line('t1', 'TRANSFER_IN', 'Retrait trading', 200, { accountId: 'acc-trading' }),
  line('s1', 'SAVINGS', 'Livret A', 836, { accountId: 'acc-livret' }),
  line('s2', 'SAVINGS', 'PEG', 700, { accountId: 'acc-peg' }),
  line('s3', 'SAVINGS', 'PEA', 0, { accountId: 'acc-pea' }),
  line('e1', 'EXPENSE', 'Loyer', 805, { categoryId: 'exp-rent' }),
  line('e2', 'EXPENSE', 'Charges', 120, { categoryId: 'exp-charges' }),
  line('e3', 'EXPENSE', 'Courses', 300, { categoryId: 'exp-groceries' }),
  line('e4', 'EXPENSE', 'Sorties / loisirs', 200, { categoryId: 'exp-leisure' }),
  line('e5', 'EXPENSE', 'Transport', 100, { categoryId: 'exp-transport' }),
  line('e6', 'EXPENSE', 'Sport', 40, { categoryId: 'exp-sport' }),
  line('e7', 'EXPENSE', 'Abonnements', 7, { categoryId: 'exp-subs' }),
  line('e8', 'EXPENSE', 'Autres', 250, { categoryId: 'exp-other' }),
];

describe('budget — workbook October 2026 imported as manual monthly figures', () => {
  const manual = [
    { kind: 'INCOME' as const, categoryId: 'inc-salary', amount: d(2550) },
    { kind: 'INCOME' as const, categoryId: 'inc-airbnb', amount: d(1300) },
    { kind: 'SAVINGS' as const, accountId: 'acc-livret', amount: d(1220) },
    { kind: 'SAVINGS' as const, accountId: 'acc-peg', amount: d(700) },
    ...(
      [
        ['exp-rent', 805],
        ['exp-charges', 120],
        ['exp-groceries', 360],
        ['exp-leisure', 45],
        ['exp-transport', 100],
        ['exp-sport', 65],
        ['exp-subs', 7],
        ['exp-other', 400],
      ] as const
    ).map(([categoryId, amount]) => ({ kind: 'EXPENSE' as const, categoryId, amount: d(amount) })),
  ];
  const r = computeBudget({ month: '2026-10', timeZone: TZ, baseCurrency: 'EUR', plan: octPlan, transactions: [], categories, manualActuals: manual, fx, ledgerStartDate: '2026-11-01', today: '2026-11-14' });

  it('reproduces the workbook totals (income 3,850 / savings 1,920 / expenses 1,902 / remaining 28)', () => {
    expect(r.coverage).toBe('MANUAL_ONLY');
    expectDec(r.income.actual.value, 3850);
    expectDec(r.savings.actual.value, 1920);
    expectDec(r.expenses.actual.value, 1902);
    // Trading withdrawal (planned 200) was not recorded → remaining is incomplete, not silently 28
    expect(r.transfersIn.actual.value).toBeNull();
    expect(r.remaining.actual.value).toBeNull();
  });

  it('a planned trading withdrawal is capital, not income (W4)', () => {
    expectDec(r.income.planned, 3386);
    expectDec(r.transfersIn.planned, 200);
  });

  it('one variance convention: actual − planned (W6)', () => {
    const groceries = r.expenses.lines.find((l) => l.line.id === 'e3')!;
    expectDec(groceries.variance, 60);
    expect(groceries.status).toBe('OVER');
    const leisure = r.expenses.lines.find((l) => l.line.id === 'e4')!;
    expectDec(leisure.variance, -155);
    expect(leisure.status).toBe('ON_TRACK');
  });

  it('lines without a figure are NOT RECORDED rather than zero (W7)', () => {
    const pea = r.savings.lines.find((l) => l.line.id === 's3')!;
    expect(pea.actual.value).toBeNull();
    expect(pea.status).toBe('NO_DATA');
  });

  it('savings rate = (income − expenses) / income', () => {
    expectDec(r.savingsRate.actual.value, dec(3850 - 1902).div(3850));
  });
});

describe('budget — the Nov-26 plan is over-allocated by 42 € (W8)', () => {
  it('surfaces the unallocated amount', () => {
    const plan = [
      line('i1', 'INCOME', 'Salaire', 2550, { categoryId: 'inc-salary' }),
      line('i2', 'INCOME', 'Airbnb', 800, { categoryId: 'inc-airbnb' }),
      line('s1', 'SAVINGS', 'Livret A', 800, { accountId: 'acc-livret' }),
      line('s2', 'SAVINGS', 'PEG', 700, { accountId: 'acc-peg' }),
      line('s4', 'SAVINGS', 'Trading', 200, { accountId: 'acc-trading' }),
      ...[805, 120, 300, 100, 100, 7, 60, 200].map((v, i) => line(`e${i}`, 'EXPENSE', `x${i}`, v, { categoryId: categories[3 + i]!.id })),
    ];
    const r = computeBudget({ month: '2026-12', timeZone: TZ, baseCurrency: 'EUR', plan, transactions: [], categories, fx, ledgerStartDate: '2026-11-01', today: '2026-11-14' });
    expectDec(r.unallocatedPlan, -42);
    expect(r.quality.issues.map((i) => i.code)).toContain('PLAN_OVER_ALLOCATED');
    expect(r.period).toBe('FUTURE');
    expect(r.income.actual.value).toBeNull();
  });
});

describe('budget — ledger-based month', () => {
  const txs = [
    f.income({ id: 'n1', occurredAt: at('2026-11-27T10:00:00Z'), accountId: 'acc-bank', categoryId: 'inc-salary', currency: 'EUR', amount: d(2550) }),
    f.expense({ id: 'n2', occurredAt: at('2026-11-05T10:00:00Z'), accountId: 'acc-bank', categoryId: 'exp-rent', currency: 'EUR', amount: d(805) }),
    f.expense({ id: 'n3', occurredAt: at('2026-11-08T10:00:00Z'), accountId: 'acc-bank', categoryId: 'exp-groceries', currency: 'EUR', amount: d(84.5) }),
    f.refund({ id: 'n4', occurredAt: at('2026-11-09T10:00:00Z'), accountId: 'acc-bank', categoryId: 'exp-groceries', currency: 'EUR', amount: d(4.5) }),
    f.expense({ id: 'n5', occurredAt: at('2026-11-10T10:00:00Z'), accountId: 'acc-bank', categoryId: 'exp-travel', currency: 'EUR', amount: d(236) }),
    f.transfer({ id: 'n6', occurredAt: at('2026-11-28T10:00:00Z'), fromAccountId: 'acc-bank', toAccountId: 'acc-livret', currency: 'EUR', amount: d(800) }),
    // Moving money between two savings accounts must not change total savings
    f.transfer({ id: 'n7', occurredAt: at('2026-11-29T10:00:00Z'), fromAccountId: 'acc-livret', toAccountId: 'acc-pea', currency: 'EUR', amount: d(300) }),
    // Paris midnight edge: Oct 31 23:30 UTC = Nov 1 00:30 Paris → November
    f.expense({ id: 'n8', occurredAt: at('2026-10-31T23:30:00Z'), accountId: 'acc-bank', categoryId: 'exp-leisure', currency: 'EUR', amount: d(30) }),
  ];
  const plan = [
    line('i1', 'INCOME', 'Salaire', 2550, { categoryId: 'inc-salary' }),
    line('s1', 'SAVINGS', 'Livret A', 800, { accountId: 'acc-livret' }),
    line('s2', 'SAVINGS', 'PEA', 0, { accountId: 'acc-pea' }),
    line('e1', 'EXPENSE', 'Logement', 925, { categoryId: 'exp-housing' }),
    line('e3', 'EXPENSE', 'Courses', 300, { categoryId: 'exp-groceries' }),
    line('e4', 'EXPENSE', 'Loisirs', 100, { categoryId: 'exp-leisure' }),
  ];
  const r = computeBudget({ month: '2026-11', timeZone: TZ, baseCurrency: 'EUR', plan, transactions: txs, categories, fx, ledgerStartDate: '2026-11-01', today: '2026-11-30' });

  it('sub-categories roll up to the planned parent; refunds reduce spending', () => {
    expectDec(r.expenses.lines.find((l) => l.line.id === 'e1')!.actual.value, 805);
    expectDec(r.expenses.lines.find((l) => l.line.id === 'e3')!.actual.value, 80);
  });

  it('uses the Paris calendar for month boundaries', () => {
    expectDec(r.expenses.lines.find((l) => l.line.id === 'e4')!.actual.value, 30);
  });

  it('unplanned spending is listed and included in totals', () => {
    expect(r.unplanned.map((u) => [u.name, u.actual.toFixed()])).toEqual([['Voyages', '236']]);
    expectDec(r.expenses.actual.value, 805 + 80 + 30 + 236);
  });

  it('savings = net contributions; a Livret A → PEA move does not add savings', () => {
    expectDec(r.savings.lines.find((l) => l.line.id === 's1')!.actual.value, 500);
    expectDec(r.savings.lines.find((l) => l.line.id === 's2')!.actual.value, 300);
    expectDec(r.savings.actual.value, 800);
    expectDec(r.remaining.actual.value, 2550 - 800 - 1151);
  });
});

describe('recurring rules', () => {
  const rent: RecurringRule = { id: 'r-rent', name: 'Loyer', kind: 'EXPENSE', amount: d(805), currency: 'EUR', accountId: 'acc-bank', categoryId: 'exp-rent', frequency: 'MONTHLY', dayOfMonth: 31, startDate: '2026-11-01', active: true };

  it('day 31 clamps to the end of shorter months', () => {
    expect(occurrences(rent, '2026-11-01', '2027-03-31')).toEqual(['2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31']);
  });

  it('weekly, yearly, intervals and end dates', () => {
    expect(occurrences({ ...rent, frequency: 'WEEKLY', weekday: 1, dayOfMonth: null }, '2026-11-01', '2026-11-30')).toEqual(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']);
    expect(occurrences({ ...rent, frequency: 'YEARLY', monthOfYear: 2, dayOfMonth: 29, startDate: '2027-01-01' }, '2027-01-01', '2029-12-31')).toEqual(['2027-02-28', '2028-02-29', '2029-02-28']);
    expect(occurrences({ ...rent, interval: 3, endDate: '2027-06-30' }, '2026-11-01', '2027-12-31')).toEqual(['2026-11-30', '2027-02-28', '2027-05-31']);
    expect(occurrences({ ...rent, active: false }, '2026-11-01', '2027-12-31')).toEqual([]);
  });

  it('forecast items are not actuals until confirmed', () => {
    const items = forecastRecurring([rent], [{ ruleId: 'r-rent', occurrenceDate: '2026-11-30', transactionId: 'tx-1' }], '2026-11-01', '2027-01-31', '2026-12-31');
    expect(items.map((i) => [i.date, i.status])).toEqual([
      ['2026-11-30', 'CONFIRMED'],
      ['2026-12-31', 'DUE'],
      ['2027-01-31', 'UPCOMING'],
    ]);
  });

  it('feeds "expected" amounts into the budget without counting them as actual', () => {
    const items = forecastRecurring([rent], [], '2026-11-01', '2026-11-30', '2026-11-14');
    const r = computeBudget({ month: '2026-11', timeZone: TZ, baseCurrency: 'EUR', plan: [line('e1', 'EXPENSE', 'Loyer', 805, { categoryId: 'exp-rent' })], transactions: [], categories, fx, ledgerStartDate: '2026-11-01', today: '2026-11-14', forecast: items });
    const l = r.expenses.lines[0]!;
    expectDec(l.actual.value, 0);
    expectDec(l.expectedRecurring, 805);
  });
});

describe('goals (allocation-based, no double counting)', () => {
  const goals: GoalInput[] = [
    { id: 'g-wedding', parentId: null, name: 'Mariage', targetAmount: null, currency: 'EUR', targetDate: '2028-06-01', priority: 1, monthlyTarget: null, status: 'ACTIVE' },
    { id: 'g-core', parentId: 'g-wedding', name: 'Mariage (réception)', targetAmount: d(22000), currency: 'EUR', targetDate: '2028-06-01', priority: 1, monthlyTarget: null, status: 'ACTIVE' },
    { id: 'g-ring', parentId: 'g-wedding', name: 'Bague + alliances', targetAmount: d(5000), currency: 'EUR', targetDate: '2027-04-01', priority: 1, monthlyTarget: d(800), status: 'ACTIVE' },
    { id: 'g-house', parentId: null, name: 'Apport immobilier', targetAmount: null, currency: 'EUR', targetDate: '2029-01-01', priority: 2, monthlyTarget: null, status: 'ACTIVE' },
  ];
  const base = {
    goals,
    accountValues: new Map([
      ['acc-peg', valued(d(11600))],
      ['acc-livret', valued(d(1220))],
    ]),
    monthlyContributions: new Map<string, ReturnType<typeof d>[]>(),
    asOf: '2026-11-14',
  };

  it('PEG funds the reception, Livret A the ring; the parent sums its children', () => {
    const r = computeGoals({ ...base, allocations: [
      { goalId: 'g-core', accountId: 'acc-peg', mode: 'PERCENT', value: d(100) },
      { goalId: 'g-ring', accountId: 'acc-livret', mode: 'PERCENT', value: d(100) },
    ] });
    const wedding = r.goals.find((g) => g.goal.id === 'g-wedding')!;
    expectDec(wedding.current.value, 12820);
    expectDec(wedding.target, 27000);
    const ring = wedding.children.find((c) => c.goal.id === 'g-ring')!;
    expectDec(ring.remaining, 3780);
    expect(ring.monthsLeft).toBe(5);
    expectDec(ring.requiredMonthly, 756); // workbook showed a stale 435 (W12)
    // planned pace 800/month → ceil(3780/800) = 5 months → 2027-04-14 > 2027-04-01
    expect(ring.projectedCompletion).toBe('2027-04-14');
    expect(ring.status).toBe('BEHIND');
    expect(ring.pace.source).toBe('PLANNED');
    const house = r.goals.find((g) => g.goal.id === 'g-house')!;
    expect(house.status).toBe('NO_TARGET');
  });

  it('the same account cannot fund two goals beyond 100 % (W13)', () => {
    const r = computeGoals({ ...base, allocations: [
      { goalId: 'g-core', accountId: 'acc-peg', mode: 'PERCENT', value: d(100) },
      { goalId: 'g-house', accountId: 'acc-peg', mode: 'PERCENT', value: d(100) },
    ] });
    expect(r.quality.issues.map((i) => i.code)).toContain('ALLOCATION_OVER_100');
    const core = r.goals[0]!.children.find((c) => c.goal.id === 'g-core')!;
    const house = r.goals.find((g) => g.goal.id === 'g-house')!;
    expectDec(core.current.value!.plus(house.current.value!), 11600);
  });

  it('fixed amounts are served first by priority, the rest is unallocated', () => {
    const r = computeGoals({ ...base, allocations: [{ goalId: 'g-ring', accountId: 'acc-livret', mode: 'AMOUNT', value: d(1000) }] });
    expectDec(r.unallocated.get('acc-livret')!.value, 220);
    expectDec(r.unallocated.get('acc-peg')!.value, 11600);
  });

  it('a transfer between two accounts funding the same goal leaves progress unchanged', () => {
    const allocations = [
      { goalId: 'g-ring', accountId: 'acc-livret', mode: 'PERCENT' as const, value: d(100) },
      { goalId: 'g-ring', accountId: 'acc-pea', mode: 'PERCENT' as const, value: d(100) },
    ];
    const before = computeGoals({ ...base, accountValues: new Map([['acc-livret', valued(d(1220))], ['acc-pea', valued(ZERO)]]), allocations });
    const after = computeGoals({ ...base, accountValues: new Map([['acc-livret', valued(d(420))], ['acc-pea', valued(d(800))]]), allocations });
    const ring = (r: ReturnType<typeof computeGoals>) => r.goals[0]!.children.find((c) => c.goal.id === 'g-ring')!.current.value!;
    expectDec(ring(before), ring(after));
  });

  it('projection from real contribution history beats the plan', () => {
    const r = computeGoals({
      ...base,
      allocations: [{ goalId: 'g-ring', accountId: 'acc-livret', mode: 'PERCENT', value: d(100) }],
      monthlyContributions: new Map([['acc-livret', [d(1220), d(900), d(1000)]]]),
    });
    const ring = r.goals[0]!.children.find((c) => c.goal.id === 'g-ring')!;
    expect(ring.pace.source).toBe('HISTORY');
    expectDec(ring.pace.monthly, dec(3120).div(3));
    expect(ring.projectedCompletion).toBe('2027-03-14'); // ceil(3780/1040) = 4 months after 2026-11-14
    expect(ring.status).toBe('ON_TRACK');
  });
});

describe('net worth', () => {
  const acc = (id: string, extra: Partial<AccountInfo>): AccountInfo => ({ id, name: id, type: 'BANK', currency: 'EUR', reportingClass: 'LIQUIDITY', valuationMode: 'LEDGER', includeInNetWorth: true, costMethod: 'AVERAGE_COST', isTrading: false, ...extra });
  const accounts = [
    acc('acc-bank', {}),
    acc('acc-livret', { type: 'CASH_SAVINGS', reportingClass: 'SAVINGS' }),
    acc('acc-cfd', { type: 'CFD_BROKER', reportingClass: 'TRADING', isTrading: true }),
  ];
  const txs = [
    f.openingBalance({ id: 'o1', occurredAt: at('2026-11-01'), accountId: 'acc-bank', currency: 'EUR', amount: d(3000), openingCategoryId: 'cat-opening' }),
    f.income({ id: 'o2', occurredAt: at('2026-11-27'), accountId: 'acc-bank', categoryId: 'inc-salary', currency: 'EUR', amount: d(2550) }),
    f.expense({ id: 'o3', occurredAt: at('2026-11-05'), accountId: 'acc-bank', categoryId: 'exp-rent', currency: 'EUR', amount: d(805) }),
    f.transfer({ id: 'o4', occurredAt: at('2026-11-10'), fromAccountId: 'acc-bank', toAccountId: 'acc-livret', currency: 'EUR', amount: d(1000) }),
    f.transfer({ id: 'o5', occurredAt: at('2026-11-11'), fromAccountId: 'acc-bank', toAccountId: 'acc-cfd', currency: 'EUR', amount: d(500) }),
    f.bonusCredit({ id: 'o6', occurredAt: at('2026-11-11T01:00:00Z'), accountId: 'acc-cfd', bonusCategoryId: 'cat-bonus', currency: 'EUR', amount: d(250) }),
    f.tradeResult({ id: 'o7', occurredAt: at('2026-11-12'), accountId: 'acc-cfd', currency: 'EUR', grossPnl: d(-60), commission: d(-4), pnlCategoryId: 'cat-pnl', commissionCategoryId: 'cat-com', swapCategoryId: 'cat-swap' })!,
  ];
  const asOf = at('2026-11-30');
  const valuations = accounts.map((a) => valueAccount({ account: a, transactions: txs, positions: [], snapshots: [], prices: new PriceTable(), fx, at: asOf, timeZone: TZ, baseCurrency: 'EUR', hasOpenPositions: false }));
  const nw = computeNetWorth(accounts, valuations);

  it('total excludes broker credit; breakdown by activity', () => {
    expectDec(nw.total.value, 3000 + 2550 - 805 - 64);
    expectDec(nw.excludedBrokerCredit.value, 250);
    const byClass = Object.fromEntries(nw.byReportingClass.map((b) => [b.key, b.value.value?.toFixed()]));
    expect(byClass).toEqual({ LIQUIDITY: '3245', SAVINGS: '1000', TRADING: '436', LONG_TERM: '0', OTHER: '0' });
    expectDec(nw.liquidCash.value, 3245);
  });

  it('explains the change: income − expenses + trading, transfers and bonus explain nothing', () => {
    const scope = new Set(accounts.map((a) => a.id));
    const effects = scopeEffects(txs.filter((t) => t.id !== 'o1'), scope, { baseCurrency: 'EUR' });
    const change = decomposeNetWorthChange(valued(d(3000)), nw.total, effects, { baseCurrency: 'EUR', fx, timeZone: TZ });
    expectDec(change.income, 2550);
    expectDec(change.expenses, -805);
    expectDec(change.tradingRealized, -64);
    expectDec(change.externalTransfers, 0);
    expectDec(change.thirdParty, 0);
    expectDec(change.marketAndValuation.value, 0);
    expectDec(change.change.value, 1681);
  });
});
