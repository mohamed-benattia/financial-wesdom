import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ZERO } from '../src/core/decimal';
import { MoneyBag } from '../src/core/money-bag';
import { balancesOf, computeBalances } from '../src/ledger/balances';
import * as f from '../src/ledger/factories';
import { scopeEffect, scopeEffects, summarizeEffects } from '../src/ledger/flows';
import type { LedgerTransaction } from '../src/ledger/types';
import { validateTransaction } from '../src/ledger/validate';
import { CAT, at, d, expectDec, id } from './helpers';

const BASE = { baseCurrency: 'EUR' };
const BANK = 'acc-bank';
const BROKER = 'acc-broker';
const LIVRET = 'acc-livret-a';
const PEG = 'acc-peg';

/** Sum of in-scope value change explained by components, per currency. */
function explained(effects: ReturnType<typeof scopeEffects>): MoneyBag {
  const bag = new MoneyBag();
  for (const e of effects) for (const c of e.components) bag.add(c.currency, c.amount);
  return bag;
}

describe('validation (double-entry)', () => {
  it('accepts balanced single-currency entries and rejects unbalanced ones', () => {
    const ok: LedgerTransaction = {
      id: 't1',
      occurredAt: at('2026-11-01'),
      type: 'EXPENSE',
      lines: [
        { kind: 'CASH', accountId: BANK, currency: 'EUR', amount: d(-805) },
        { kind: 'CATEGORY', categoryId: CAT.rent, nature: 'EXPENSE', currency: 'EUR', amount: d(805) },
      ],
    };
    expect(validateTransaction(ok)).toEqual([]);
    const bad = { ...ok, lines: [ok.lines[0]!, { ...ok.lines[1]!, amount: d(800) }] };
    expect(validateTransaction(bad).map((e) => e.code)).toEqual(['UNBALANCED']);
  });

  it('requires base amounts on multi-currency entries and checks they balance', () => {
    const tx: LedgerTransaction = {
      id: 't2',
      occurredAt: at('2026-11-01'),
      type: 'TRANSFER',
      lines: [
        { kind: 'CASH', accountId: BANK, currency: 'EUR', amount: d(-1000) },
        { kind: 'CASH', accountId: BROKER, currency: 'USD', amount: d(1085) },
      ],
    };
    expect(validateTransaction(tx).map((e) => e.code)).toEqual(['MISSING_BASE_AMOUNT', 'MISSING_BASE_AMOUNT']);
    tx.lines[0]!.amountBase = d(-1000);
    tx.lines[1]!.amountBase = d(999);
    expect(validateTransaction(tx).map((e) => e.code)).toEqual(['UNBALANCED_BASE']);
    tx.lines[1]!.amountBase = d(1000);
    expect(validateTransaction(tx)).toEqual([]);
  });

  it('rejects structural errors', () => {
    const tx: LedgerTransaction = {
      id: 't3',
      occurredAt: at('2026-11-01'),
      type: 'EXPENSE',
      lines: [
        { kind: 'CASH', currency: 'EUR', amount: d(-5) },
        { kind: 'CATEGORY', categoryId: CAT.rent, currency: 'eur', amount: d(5) },
      ],
    };
    const codes = validateTransaction(tx).map((e) => e.code);
    expect(codes).toContain('MISSING_ACCOUNT');
    expect(codes).toContain('MISSING_NATURE');
    expect(codes).toContain('INVALID_CURRENCY');
  });
});

describe("the user's reference example: 500 + 300 deposits, 100 withdrawal, 150 profit", () => {
  const txs: LedgerTransaction[] = [
    f.transfer({ id: 'e1', occurredAt: at('2026-01-05'), fromAccountId: BANK, toAccountId: BROKER, currency: 'EUR', amount: d(500), type: 'DEPOSIT' }),
    f.tradeResult({ id: 'e2', occurredAt: at('2026-01-10'), accountId: BROKER, currency: 'EUR', grossPnl: d(-120), pnlCategoryId: CAT.tradingPnl, commissionCategoryId: CAT.commission, swapCategoryId: CAT.swap })!,
    f.transfer({ id: 'e3', occurredAt: at('2026-02-01'), fromAccountId: BANK, toAccountId: BROKER, currency: 'EUR', amount: d(300), type: 'DEPOSIT' }),
    f.tradeResult({ id: 'e4', occurredAt: at('2026-02-15'), accountId: BROKER, currency: 'EUR', grossPnl: d(270), pnlCategoryId: CAT.tradingPnl, commissionCategoryId: CAT.commission, swapCategoryId: CAT.swap })!,
    f.transfer({ id: 'e5', occurredAt: at('2026-03-01'), fromAccountId: BROKER, toAccountId: BANK, currency: 'EUR', amount: d(100), type: 'WITHDRAWAL' }),
  ];

  it('equity is 850, net external capital is 700, net P&L is +150', () => {
    const broker = balancesOf(txs, BROKER);
    expectDec(broker.cash.get('EUR'), 850);

    const effects = scopeEffects(txs, new Set([BROKER]), BASE);
    const s = summarizeEffects(effects);
    expectDec(s.contributions.get('EUR'), 800);
    expectDec(s.withdrawals.get('EUR'), 100);
    expectDec(s.byClass.get('EXTERNAL')!.get('EUR'), 700);
    expectDec(s.byClass.get('PERFORMANCE')!.get('EUR'), 150);
    expect(s.byClass.get('THIRD_PARTY')).toBeUndefined();
    // Identity: equity = net external capital + performance
    expectDec(broker.cash.get('EUR').minus(s.byClass.get('EXTERNAL')!.get('EUR')), 150);
  });

  it('a withdrawal is not a loss and a deposit is not a profit', () => {
    const deposit = scopeEffect(txs[0]!, new Set([BROKER]), BASE)!;
    expect(deposit.components.map((c) => c.flowClass)).toEqual(['EXTERNAL']);
    const withdrawal = scopeEffect(txs[4]!, new Set([BROKER]), BASE)!;
    expect(withdrawal.components.map((c) => c.flowClass)).toEqual(['EXTERNAL']);
    expectDec(withdrawal.components[0]!.amount, -100);
  });

  it('for the whole household, bank ↔ broker transfers are internal (no flow at all)', () => {
    const effects = scopeEffects(txs, new Set([BROKER, BANK]), BASE);
    const s = summarizeEffects(effects);
    expect(s.byClass.get('EXTERNAL')).toBeUndefined();
    expectDec(s.byClass.get('PERFORMANCE')!.get('EUR'), 150);
  });
});

describe('broker bonus (credit) is neither own money nor performance', () => {
  const txs = [
    f.externalTransfer({ id: 'b1', occurredAt: at('2026-01-01'), accountId: BROKER, categoryId: CAT.external, currency: 'USD', amount: d(500), direction: 'IN' }),
    f.bonusCredit({ id: 'b2', occurredAt: at('2026-01-01T01:00:00Z'), accountId: BROKER, bonusCategoryId: CAT.bonus, currency: 'USD', amount: d(250) }),
    f.tradeResult({ id: 'b3', occurredAt: at('2026-01-02'), accountId: BROKER, currency: 'USD', grossPnl: d(80), commission: d(-7), pnlCategoryId: CAT.tradingPnl, commissionCategoryId: CAT.commission, swapCategoryId: CAT.swap })!,
    f.bonusConversion({ id: 'b4', occurredAt: at('2026-01-03'), accountId: BROKER, currency: 'USD', amount: d(50) }),
    f.bonusRemoval({ id: 'b5', occurredAt: at('2026-01-04'), accountId: BROKER, bonusCategoryId: CAT.bonus, currency: 'USD', amount: d(200) }),
  ];

  it('keeps credit separate from the cash balance', () => {
    const b = balancesOf(txs, BROKER);
    expectDec(b.cash.get('USD'), '623'); // 500 + 73 + 50
    expectDec(b.credit.get('USD'), 0); // 250 − 50 − 200
    const mid = balancesOf(txs, BROKER, at('2026-01-02T12:00:00Z'));
    expectDec(mid.credit.get('USD'), 250);
    expectDec(mid.cash.get('USD'), 573);
  });

  it('bonus credit/removal produce no effect on personal value; conversion is a third-party flow', () => {
    const scope = new Set([BROKER]);
    expect(scopeEffect(txs[1]!, scope, BASE)).toBeNull();
    expect(scopeEffect(txs[4]!, scope, BASE)).toBeNull();
    const conversion = scopeEffect(txs[3]!, scope, BASE)!;
    expect(conversion.components).toHaveLength(1);
    expect(conversion.components[0]!.flowClass).toBe('THIRD_PARTY');
    expectDec(conversion.components[0]!.amount, 50);

    const s = summarizeEffects(scopeEffects(txs, scope, BASE));
    expectDec(s.byClass.get('PERFORMANCE')!.get('USD'), 73); // 80 − 7: only trading counts
    expectDec(s.byBucket.get('TRADING_COMMISSION')!.get('USD'), -7);
    expectDec(s.byClass.get('THIRD_PARTY')!.get('USD'), 50);
    expectDec(s.byClass.get('EXTERNAL')!.get('USD'), 500);
  });
});

describe('cross-currency deposit carries the executed rate', () => {
  const tx = f.transfer({
    id: 'fx1',
    occurredAt: at('2026-05-01'),
    fromAccountId: BANK,
    toAccountId: BROKER,
    currency: 'EUR',
    amount: d(1000),
    toCurrency: 'USD',
    toAmount: d(1085),
    baseCurrency: 'EUR',
    type: 'DEPOSIT',
  });

  it('is a +1,085 USD contribution for the USD broker account and −1,000 EUR for the bank', () => {
    const broker = scopeEffect(tx, new Set([BROKER]), BASE)!;
    expect(broker.components).toHaveLength(1);
    expect(broker.components[0]!.currency).toBe('USD');
    expectDec(broker.components[0]!.amount, 1085);
    const bank = scopeEffect(tx, new Set([BANK]), BASE)!;
    expectDec(bank.components[0]!.amount, -1000);
    expect(bank.components[0]!.currency).toBe('EUR');
  });

  it('is internal for a scope containing both accounts', () => {
    expect(scopeEffect(tx, new Set([BANK, BROKER]), BASE)!.components).toEqual([]);
  });

  it('requires a base amount when neither side is in the base currency', () => {
    expect(() =>
      f.transfer({ id: 'fx2', occurredAt: at('2026-05-01'), fromAccountId: BANK, toAccountId: BROKER, currency: 'GBP', amount: d(100), toCurrency: 'USD', toAmount: d(127), baseCurrency: 'EUR' }),
    ).toThrow(/baseAmount/);
  });
});

describe('investment purchase and sale are not expenses or income', () => {
  const txs = [
    f.buy({ id: 'i1', occurredAt: at('2026-03-01'), accountId: 'acc-pea', assetId: 'asset-etf', quantity: d(10), price: d(100), fees: d(5), currency: 'EUR' }),
    f.sell({ id: 'i2', occurredAt: at('2026-06-01'), accountId: 'acc-pea', assetId: 'asset-etf', quantity: d(4), price: d(120), fees: d(2), currency: 'EUR' }),
  ];

  it('produces no flow and no category line', () => {
    for (const tx of txs) {
      expect(tx.lines.some((l) => l.kind === 'CATEGORY')).toBe(false);
      expect(scopeEffect(tx, new Set(['acc-pea']), BASE)!.components).toEqual([]);
    }
    const b = balancesOf(txs, 'acc-pea');
    expectDec(b.cash.get('EUR'), '-527'); // −1005 + 478
    expectDec(b.quantities.get('asset-etf')!, 6);
  });
});

describe('employer contribution and payroll deduction', () => {
  it('abondement is income for the household and a contribution (not performance) for the PEG', () => {
    const tx = f.income({ id: 'p1', occurredAt: at('2026-10-31'), accountId: PEG, categoryId: CAT.employer, currency: 'EUR', amount: d(300), nature: 'EMPLOYER_CONTRIBUTION' });
    const e = scopeEffect(tx, new Set([PEG]), BASE)!;
    expect(e.components[0]!.bucket).toBe('EMPLOYER_CONTRIBUTION');
    expect(e.components[0]!.flowClass).toBe('EXTERNAL');
  });

  it('a salary split between bank and PEG is one income event', () => {
    const tx = f.splitIncome({
      id: 'p2',
      occurredAt: at('2026-10-28'),
      categoryId: CAT.salary,
      currency: 'EUR',
      legs: [
        { accountId: BANK, amount: d(2550) },
        { accountId: PEG, amount: d(100) },
      ],
    });
    const all = computeBalances([tx]);
    expectDec(all.get(BANK)!.cash.get('EUR'), 2550);
    expectDec(all.get(PEG)!.cash.get('EUR'), 100);
    const both = scopeEffect(tx, new Set([BANK, PEG]), BASE)!;
    expect(both.components).toHaveLength(1);
    expectDec(both.components[0]!.amount, 2650);
  });
});

describe('unclassified adjustments are reported as UNEXPLAINED', () => {
  it('defaults and explicit classes', () => {
    const unexplained = f.adjustment({ id: 'a1', occurredAt: at('2026-07-01'), accountId: BROKER, balance: 'CASH', currency: 'EUR', amount: d(-12.4), categoryId: CAT.adjustment, adjustmentClass: 'UNEXPLAINED' });
    expect(scopeEffect(unexplained, new Set([BROKER]), BASE)!.components[0]!.flowClass).toBe('UNEXPLAINED');
    const perf = f.adjustment({ id: 'a2', occurredAt: at('2026-07-01'), accountId: BROKER, balance: 'CASH', currency: 'EUR', amount: d(-12.4), categoryId: CAT.adjustment, adjustmentClass: 'PERFORMANCE' });
    expect(scopeEffect(perf, new Set([BROKER]), BASE)!.components[0]!.flowClass).toBe('PERFORMANCE');
  });
});

describe('factories', () => {
  it('omit zero commission/swap lines and return null when nothing to book', () => {
    const tx = f.tradeResult({ id: 'z1', occurredAt: at('2026-01-01'), accountId: BROKER, currency: 'EUR', grossPnl: d(12), pnlCategoryId: CAT.tradingPnl, commissionCategoryId: CAT.commission, swapCategoryId: CAT.swap })!;
    expect(tx.lines).toHaveLength(2);
    expect(
      f.tradeResult({ id: 'z2', occurredAt: at('2026-01-01'), accountId: BROKER, currency: 'EUR', grossPnl: ZERO, pnlCategoryId: CAT.tradingPnl, commissionCategoryId: CAT.commission, swapCategoryId: CAT.swap }),
    ).toBeNull();
    // Gross +5 fully eaten by commission: the zero cash line is KEPT as the account anchor,
    // otherwise the result would vanish from the account's statistics (review finding M7).
    const flat = f.tradeResult({ id: 'z3', occurredAt: at('2026-01-01'), accountId: BROKER, currency: 'EUR', grossPnl: d(5), commission: d(-5), pnlCategoryId: CAT.tradingPnl, commissionCategoryId: CAT.commission, swapCategoryId: CAT.swap })!;
    expect(flat.lines.map((l) => l.kind)).toEqual(['CASH', 'CATEGORY', 'CATEGORY']);
    expectDec(flat.lines[0]!.amount, 0);
    const effect = scopeEffect(flat, new Set([BROKER]), BASE)!;
    expect(effect.components.map((c) => [c.bucket, c.amount.toFixed()])).toEqual([
      ['TRADING_PNL', '5'],
      ['TRADING_COMMISSION', '-5'],
    ]);
  });

  it('refuse nonsensical inputs', () => {
    expect(() => f.expense({ id: 'x', occurredAt: at('2026-01-01'), accountId: BANK, categoryId: CAT.rent, currency: 'EUR', amount: d(-5) })).toThrow();
    expect(() => f.transfer({ id: 'x', occurredAt: at('2026-01-01'), fromAccountId: BANK, toAccountId: BANK, currency: 'EUR', amount: d(5) })).toThrow();
    expect(() => f.reward({ id: 'x', occurredAt: at('2026-01-01'), accountId: BANK, assetId: 'a', quantity: d(1), fairValue: ZERO, currency: 'EUR', categoryId: CAT.interest })).toThrow();
  });

  it('a refund reduces the expense category, it is not income', () => {
    const tx = f.refund({ id: 'r1', occurredAt: at('2026-01-01'), accountId: BANK, categoryId: CAT.groceries, currency: 'EUR', amount: d(12) });
    const category = tx.lines.find((l) => l.kind === 'CATEGORY')!;
    expect(category.nature).toBe('EXPENSE');
    expectDec(category.amount, -12);
  });
});

// ---------------------------------------------------------------------------
// Property-based invariants
// ---------------------------------------------------------------------------

const ACCOUNTS = [BANK, BROKER, LIVRET, PEG];
const amountArb = fc.integer({ min: 1, max: 1_000_000 }).map((cents) => d(cents).div(100));

const txArb = fc.oneof(
  fc.record({ kind: fc.constant('transfer' as const), from: fc.constantFrom(...ACCOUNTS), to: fc.constantFrom(...ACCOUNTS), amount: amountArb }),
  fc.record({ kind: fc.constant('income' as const), account: fc.constantFrom(...ACCOUNTS), amount: amountArb }),
  fc.record({ kind: fc.constant('expense' as const), account: fc.constantFrom(...ACCOUNTS), amount: amountArb }),
  fc.record({ kind: fc.constant('trade' as const), account: fc.constantFrom(...ACCOUNTS), gross: fc.integer({ min: -50_000, max: 50_000 }), commission: fc.integer({ min: -500, max: 0 }) }),
  fc.record({ kind: fc.constant('bonus' as const), account: fc.constantFrom(...ACCOUNTS), amount: amountArb }),
);

type TxSpec = typeof txArb extends fc.Arbitrary<infer T> ? T : never;

function materialise(specs: TxSpec[]): LedgerTransaction[] {
  const out: LedgerTransaction[] = [];
  specs.forEach((s, i) => {
    const base = { id: `p-${String(i).padStart(4, '0')}`, occurredAt: new Date(Date.UTC(2026, 0, 1) + i * 3_600_000) };
    switch (s.kind) {
      case 'transfer':
        if (s.from !== s.to) out.push(f.transfer({ ...base, fromAccountId: s.from, toAccountId: s.to, currency: 'EUR', amount: s.amount }));
        break;
      case 'income':
        out.push(f.income({ ...base, accountId: s.account, categoryId: CAT.salary, currency: 'EUR', amount: s.amount }));
        break;
      case 'expense':
        out.push(f.expense({ ...base, accountId: s.account, categoryId: CAT.rent, currency: 'EUR', amount: s.amount }));
        break;
      case 'trade': {
        const tx = f.tradeResult({ ...base, accountId: s.account, currency: 'EUR', grossPnl: d(s.gross).div(100), commission: d(s.commission).div(100), pnlCategoryId: CAT.tradingPnl, commissionCategoryId: CAT.commission, swapCategoryId: CAT.swap });
        if (tx) out.push(tx);
        break;
      }
      case 'bonus':
        out.push(f.bonusCredit({ ...base, accountId: s.account, bonusCategoryId: CAT.bonus, currency: 'EUR', amount: s.amount }));
        break;
    }
  });
  return out;
}

describe('invariants (property-based)', () => {
  it('every factory-built transaction balances', () => {
    fc.assert(
      fc.property(fc.array(txArb, { maxLength: 40 }), (specs) => {
        for (const tx of materialise(specs)) expect(validateTransaction(tx)).toEqual([]);
      }),
    );
  });

  it('for ANY scope, Σ components = in-scope value change (nothing unexplained by construction)', () => {
    fc.assert(
      fc.property(fc.array(txArb, { maxLength: 40 }), fc.subarray(ACCOUNTS, { minLength: 1 }), (specs, scopeList) => {
        const txs = materialise(specs);
        const scope = new Set(scopeList);
        const effects = scopeEffects(txs, scope, BASE);
        const change = new MoneyBag();
        for (const e of effects) change.addBag(e.inScope);
        expect(explained(effects).get('EUR').equals(change.get('EUR'))).toBe(true);
        // and the in-scope change equals the balance change of the scope
        const balances = computeBalances(txs, { accountIds: scope });
        let total = ZERO;
        for (const b of balances.values()) total = total.plus(b.cash.get('EUR'));
        expect(total.equals(change.get('EUR'))).toBe(true);
      }),
    );
  });

  it('internal transfers never change total net worth and never create flows for the full scope', () => {
    fc.assert(
      fc.property(fc.array(txArb, { maxLength: 40 }), (specs) => {
        const txs = materialise(specs);
        const all = new Set(ACCOUNTS);
        const withTransfers = summarizeEffects(scopeEffects(txs, all, BASE));
        const withoutTransfers = summarizeEffects(scopeEffects(txs.filter((t) => t.type !== 'TRANSFER'), all, BASE));
        expect(withTransfers.byBucket.get('TRANSFER')).toBeUndefined();
        const nw = (list: LedgerTransaction[]) => {
          let t = ZERO;
          for (const b of computeBalances(list).values()) t = t.plus(b.cash.get('EUR'));
          return t;
        };
        expect(nw(txs).equals(nw(txs.filter((t) => t.type !== 'TRANSFER')))).toBe(true);
        expect(
          (withTransfers.byClass.get('PERFORMANCE')?.get('EUR') ?? ZERO).equals(
            withoutTransfers.byClass.get('PERFORMANCE')?.get('EUR') ?? ZERO,
          ),
        ).toBe(true);
      }),
    );
  });

  it('bonus credit never changes personal cash or performance', () => {
    fc.assert(
      fc.property(fc.array(txArb, { maxLength: 40 }), (specs) => {
        const txs = materialise(specs);
        const noBonus = txs.filter((t) => t.type !== 'BONUS_CREDIT');
        const cashOf = (list: LedgerTransaction[]) => {
          let t = ZERO;
          for (const b of computeBalances(list).values()) t = t.plus(b.cash.get('EUR'));
          return t;
        };
        expect(cashOf(txs).equals(cashOf(noBonus))).toBe(true);
        const perf = (list: LedgerTransaction[]) =>
          summarizeEffects(scopeEffects(list, new Set(ACCOUNTS), BASE)).byClass.get('PERFORMANCE')?.get('EUR') ?? ZERO;
        expect(perf(txs).equals(perf(noBonus))).toBe(true);
      }),
    );
  });
});
