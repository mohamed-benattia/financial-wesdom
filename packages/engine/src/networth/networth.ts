import type { AccountInfo, AccountType, ReportingClass } from '../accounts/types';
import { asEstimated, sumValued } from '../core/aggregate';
import { type Dec, ZERO } from '../core/decimal';
import { localDateOf } from '../core/dates';
import { type Quality, type Valued, OK, mergeQuality, qualityIssue, valued } from '../core/quality';
import type { FxTable } from '../fx/fx-table';
import type { ScopeEffect } from '../ledger/flows';
import type { AccountValuation, AssetInfo } from '../investments/valuation';

export interface NetWorthBreakdownItem {
  key: string;
  value: Valued<Dec>;
  /** value / total (null when not computable). */
  share: Dec | null;
}

export interface NetWorthResult {
  /** Σ personal values of accounts included in net worth (broker credit excluded). */
  total: Valued<Dec>;
  byReportingClass: NetWorthBreakdownItem[];
  byAccountType: NetWorthBreakdownItem[];
  /** Look-through: holdings by asset class, cash as CASH, statement-valued plans by their type. */
  byAssetClass: NetWorthBreakdownItem[];
  byAccount: Array<{ account: AccountInfo; value: Valued<Dec>; share: Dec | null }>;
  liquidCash: Valued<Dec>;
  /** Broker bonus credit — shown for information, never part of net worth. */
  excludedBrokerCredit: Valued<Dec>;
  quality: Quality;
}

const SNAPSHOT_ASSET_CLASS: Partial<Record<AccountType, string>> = {
  EMPLOYEE_SAVINGS: 'FUND',
  RETIREMENT: 'FUND',
  REAL_ESTATE: 'REAL_ESTATE',
  OTHER_ASSET: 'OTHER',
};

export function computeNetWorth(
  accounts: AccountInfo[],
  valuations: AccountValuation[],
  assets: Map<string, AssetInfo> = new Map(),
  asOf: Date = valuations[0]?.at ?? new Date(),
): NetWorthResult {
  const vById = new Map(valuations.map((v) => [v.accountId, v]));
  // An account archived later still belonged to you at `asOf` (historical net worth).
  const included = accounts.filter((a) => a.includeInNetWorth && !(a.archivedAt && a.archivedAt.getTime() <= asOf.getTime()));
  const rows = included.map((a) => {
    const v = vById.get(a.id);
    return {
      account: a,
      valuation: v,
      value: v ? v.personalValueBase : ({ value: null, quality: qualityIssue('NOT_VALUED', 'MISSING', `${a.name} was not valued`) } as Valued<Dec>),
    };
  });
  const total = sumValued(rows.map((r) => r.value), 'Net worth');
  const share = (v: Valued<Dec>): Dec | null => (v.value !== null && total.value !== null && total.value.greaterThan(0) ? v.value.div(total.value) : null);
  const group = (keyOf: (a: AccountInfo) => string): NetWorthBreakdownItem[] => {
    const m = new Map<string, Valued<Dec>[]>();
    for (const r of rows) {
      const k = keyOf(r.account);
      m.set(k, [...(m.get(k) ?? []), r.value]);
    }
    return [...m.entries()].map(([key, vs]) => {
      const value = sumValued(vs, key);
      return { key, value, share: share(value) };
    });
  };

  // look-through by asset class
  const assetParts = new Map<string, Valued<Dec>[]>();
  const pushPart = (k: string, v: Valued<Dec>) => assetParts.set(k, [...(assetParts.get(k) ?? []), v]);
  for (const r of rows) {
    const v = r.valuation;
    if (!v) {
      pushPart('UNVALUED', r.value);
      continue;
    }
    if (r.account.valuationMode === 'SNAPSHOT') {
      pushPart(SNAPSHOT_ASSET_CLASS[r.account.type] ?? 'OTHER', v.personalValueBase);
      continue;
    }
    if (r.account.isTrading) {
      pushPart('TRADING', v.personalValueBase);
      continue;
    }
    pushPart('CASH', v.cashBase);
    for (const h of v.holdings) pushPart(assets.get(h.assetId)?.assetClass ?? 'OTHER', h.marketValueBase);
  }
  const byAssetClass = [...assetParts.entries()].map(([key, vs]) => {
    const value = sumValued(vs, key);
    return { key, value, share: share(value) };
  });

  const liquid = rows.filter((r) => r.account.reportingClass === 'LIQUIDITY').map((r) => r.valuation?.cashBase ?? r.value);
  const credit = included.map((a) => vById.get(a.id)?.creditBase).filter((c): c is Valued<Dec> => !!c);

  return {
    total,
    byReportingClass: (['LIQUIDITY', 'SAVINGS', 'LONG_TERM', 'TRADING', 'OTHER'] as ReportingClass[]).map((k) => {
      const value = sumValued(rows.filter((r) => r.account.reportingClass === k).map((r) => r.value), k);
      return { key: k, value, share: share(value) };
    }),
    byAccountType: group((a) => a.type),
    byAssetClass,
    byAccount: rows.map((r) => ({ account: r.account, value: r.value, share: share(r.value) })),
    liquidCash: liquid.length ? sumValued(liquid, 'Liquid cash') : valued(ZERO),
    excludedBrokerCredit: credit.length ? sumValued(credit, 'Broker credit') : valued(ZERO),
    quality: total.quality,
  };
}

export interface NetWorthChange {
  start: Valued<Dec>;
  end: Valued<Dec>;
  change: Valued<Dec>;
  /** Household income (salary, Airbnb, employer contributions). */
  income: Dec;
  /** Consumption (negative). */
  expenses: Dec;
  /** Opening balances and money from/to untracked accounts. */
  externalTransfers: Dec;
  /** Realised trading result (P&L, commissions, swaps). */
  tradingRealized: Dec;
  /** Dividends, interest, fees, FX results. */
  investmentIncomeAndCosts: Dec;
  /** Bonus converted to cash and other third-party money. */
  thirdParty: Dec;
  unexplained: Dec;
  /** Residual: price moves on holdings (realised + unrealised), floating P&L and FX translation. */
  marketAndValuation: Valued<Dec>;
  quality: Quality;
}

/**
 * Explains a change in net worth: ΔNW = income + expenses + external transfers +
 * trading + investment income/costs + third-party + unexplained + market & valuation.
 * `effects` must be computed with the scope = all accounts included in net worth.
 */
export function decomposeNetWorthChange(
  start: Valued<Dec>,
  end: Valued<Dec>,
  effects: ScopeEffect[],
  options: { baseCurrency: string; fx: FxTable; timeZone: string },
): NetWorthChange {
  let quality: Quality = mergeQuality(start.quality, end.quality);
  const totals = { income: ZERO, expenses: ZERO, external: ZERO, trading: ZERO, investment: ZERO, thirdParty: ZERO, unexplained: ZERO };
  let unconvertible = 0;
  for (const e of effects) {
    for (const c of e.components) {
      let amount: Dec;
      if (c.amountBase !== null) {
        amount = c.amountBase; // executed rate of the transaction itself
      } else if (c.currency === options.baseCurrency) {
        amount = c.amount;
      } else {
        const conv = options.fx.convert(c.amount, c.currency, options.baseCurrency, localDateOf(e.transaction.occurredAt, options.timeZone));
        if (conv.value === null) {
          unconvertible++; // never counted as zero
          quality = mergeQuality(quality, asEstimated(conv.quality));
          continue;
        }
        quality = mergeQuality(quality, conv.quality);
        amount = conv.value;
      }
      switch (c.bucket) {
        case 'INCOME':
        case 'EMPLOYER_CONTRIBUTION':
          totals.income = totals.income.plus(amount);
          break;
        case 'EXPENSE':
        case 'TAX':
          totals.expenses = totals.expenses.plus(amount);
          break;
        case 'OPENING':
        case 'EXTERNAL_TRANSFER':
        case 'TRANSFER':
          totals.external = totals.external.plus(amount);
          break;
        case 'TRADING_PNL':
        case 'TRADING_COMMISSION':
        case 'TRADING_SWAP':
          totals.trading = totals.trading.plus(amount);
          break;
        case 'INVESTMENT_INCOME':
        case 'INVESTMENT_COST':
        case 'FX':
          totals.investment = totals.investment.plus(amount);
          break;
        case 'BONUS':
        case 'CREDIT':
          totals.thirdParty = totals.thirdParty.plus(amount);
          break;
        case 'ADJUSTMENT':
          if (c.flowClass === 'PERFORMANCE') totals.trading = totals.trading.plus(amount);
          else if (c.flowClass === 'EXTERNAL') totals.external = totals.external.plus(amount);
          else if (c.flowClass === 'THIRD_PARTY') totals.thirdParty = totals.thirdParty.plus(amount);
          else totals.unexplained = totals.unexplained.plus(amount);
          break;
      }
    }
  }
  const explained = Object.values(totals).reduce((a, b) => a.plus(b), ZERO);
  const change: Valued<Dec> =
    start.value === null || end.value === null
      ? { value: null, quality: { ...quality, status: 'MISSING' } }
      : { value: end.value.minus(start.value), quality };
  const market: Valued<Dec> =
    change.value === null
      ? change
      : unconvertible > 0
        ? { value: null, quality: mergeQuality(quality, qualityIssue('UNCONVERTIBLE_FLOWS', 'MISSING', `${unconvertible} flow(s) could not be converted to ${options.baseCurrency}: the market/valuation residual cannot be isolated.`)) }
        : { value: change.value.minus(explained), quality };
  if (unconvertible > 0) {
    quality = mergeQuality(quality, qualityIssue('UNCONVERTIBLE_FLOWS', 'ESTIMATED', `Totals exclude ${unconvertible} flow(s) without an exchange rate.`));
  }
  return {
    start,
    end,
    change,
    income: totals.income,
    expenses: totals.expenses,
    externalTransfers: totals.external,
    tradingRealized: totals.trading,
    investmentIncomeAndCosts: totals.investment,
    thirdParty: totals.thirdParty,
    unexplained: totals.unexplained,
    marketAndValuation: market,
    quality: quality === OK ? OK : quality,
  };
}
