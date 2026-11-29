import type { Dec } from '../core/decimal';

/**
 * What a ledger line affects.
 *  CASH     – the cash balance of one of your accounts (in `currency`)
 *  CREDIT   – broker credit/bonus balance of an account: NOT your money, excluded
 *             from net worth and from personal performance
 *  ASSET    – a holding: `quantity` units of `assetId`; `amount` is the consideration
 *             exchanged (incl. transaction fees for buys, net of fees for sells)
 *  CATEGORY – nominal side: income, expense, P&L, bonus … (see CategoryNature)
 */
export type LineKind = 'CASH' | 'CREDIT' | 'ASSET' | 'CATEGORY';

/**
 * The nature of a category decides how money crossing it is interpreted.
 * See DEVELOPMENT_PLAN.md §3.2.
 */
export type CategoryNature =
  | 'INCOME' // salary, Airbnb revenue, other income
  | 'EXPENSE' // consumption (rent, groceries, Airbnb running costs …)
  | 'EMPLOYER_CONTRIBUTION' // PEG/PERCOL abondement, intéressement, participation
  | 'TAX' // income tax, social charges
  | 'OPENING' // opening balances when tracking starts
  | 'EXTERNAL_TRANSFER' // money moved to/from accounts you don't track in the app
  | 'INVESTMENT_INCOME' // dividends, interest (Livret A), staking rewards
  | 'INVESTMENT_COST' // custody/account fees not tied to a trade
  | 'TRADING_PNL' // realised P&L of closed CFD trades (gross of commission & swap)
  | 'TRADING_COMMISSION'
  | 'TRADING_SWAP'
  | 'FX' // currency conversion spread / differences
  | 'BONUS' // broker bonus credited / removed / converted
  | 'ADJUSTMENT'; // reconciliation differences (see AdjustmentClass)

/** How an ADJUSTMENT should be interpreted. Unclassified adjustments are reported as UNEXPLAINED. */
export type AdjustmentClass = 'PERFORMANCE' | 'EXTERNAL' | 'THIRD_PARTY' | 'UNEXPLAINED';

export interface LedgerLine {
  kind: LineKind;
  /** Required for CASH / CREDIT / ASSET lines. */
  accountId?: string | null;
  /** Required for CATEGORY lines. */
  categoryId?: string | null;
  /** Required for CATEGORY lines (denormalised from the category). */
  nature?: CategoryNature | null;
  /** Only for nature ADJUSTMENT. Default UNEXPLAINED. */
  adjustmentClass?: AdjustmentClass | null;
  /** ISO 4217 code (or quote currency for ASSET consideration). */
  currency: string;
  /** Signed amount in `currency`. Assets: + = increase. Categories: + = debit (expense), − = credit (income). */
  amount: Dec;
  /**
   * Amount in the base currency. Required on every line of a multi-currency
   * transaction (it carries the executed exchange rate); otherwise optional/null.
   */
  amountBase?: Dec | null;
  /** ASSET lines only. */
  assetId?: string | null;
  /** ASSET lines only: signed number of units. */
  quantity?: Dec | null;
  /**
   * ASSET acquisitions only (OPENING / external transfer-in): historical cost basis when it
   * differs from `amount` (e.g. opening position booked at market value, bought earlier at PRU).
   */
  costBasis?: Dec | null;
  /** Transaction fees embedded in `amount` (informational; already included in the consideration). */
  feeAmount?: Dec | null;
}

export type TransactionType =
  | 'OPENING_BALANCE'
  | 'INCOME'
  | 'EXPENSE'
  | 'REFUND'
  | 'TRANSFER'
  | 'DEPOSIT'
  | 'WITHDRAWAL'
  | 'BONUS_CREDIT'
  | 'BONUS_REMOVAL'
  | 'BONUS_CONVERSION'
  | 'TRADE_PNL'
  | 'COMMISSION'
  | 'SWAP'
  | 'BUY'
  | 'SELL'
  | 'DIVIDEND'
  | 'INTEREST'
  | 'FEE'
  | 'TAX'
  | 'FX_EXCHANGE'
  | 'EMPLOYER_CONTRIBUTION'
  | 'ASSET_TRANSFER'
  | 'SPLIT'
  | 'REWARD'
  | 'ADJUSTMENT';

export interface LedgerTransaction {
  id: string;
  occurredAt: Date;
  type: TransactionType;
  lines: LedgerLine[];
  description?: string | null;
}

export const ALL_NATURES: readonly CategoryNature[] = [
  'INCOME',
  'EXPENSE',
  'EMPLOYER_CONTRIBUTION',
  'TAX',
  'OPENING',
  'EXTERNAL_TRANSFER',
  'INVESTMENT_INCOME',
  'INVESTMENT_COST',
  'TRADING_PNL',
  'TRADING_COMMISSION',
  'TRADING_SWAP',
  'FX',
  'BONUS',
  'ADJUSTMENT',
] as const;

/** Money and units arriving: placed first among same-instant transactions. */
const INFLOW_TYPES = new Set<TransactionType>(['DEPOSIT', 'TRANSFER', 'INCOME', 'EMPLOYER_CONTRIBUTION', 'BONUS_CREDIT', 'REFUND', 'FX_EXCHANGE', 'BUY', 'REWARD', 'SPLIT']);

/**
 * Phase used to order transactions that share the same instant (date-only imports and
 * quick entries produce many), following the natural business order:
 *   0 opening balances → 1 money/units arriving (deposits, buys) → 2 results and costs
 *   (trades, fees, expenses, adjustments) → 3 unit transfers → 4 money/units leaving
 *   (withdrawals, sales).
 * So a same-day buy and sell is never replayed as "sell before buy", and a same-day
 * deposit is in the account before that day's trading result.
 */
function samInstantPhase(tx: LedgerTransaction): number {
  if (tx.type === 'OPENING_BALANCE') return 0;
  let acquires = false;
  let disposes = false;
  for (const l of tx.lines) {
    if (l.kind !== 'ASSET' || !l.quantity) continue;
    if (l.quantity.greaterThan(0)) acquires = true;
    else if (l.quantity.lessThan(0)) disposes = true;
  }
  if (disposes && !acquires) return 4;
  if (disposes && acquires) return 3;
  if (tx.type === 'WITHDRAWAL') return 4;
  if (INFLOW_TYPES.has(tx.type)) return 1;
  return 2;
}

/** Deterministic chronological order: occurredAt, then same-instant phase, then id. */
export function compareTransactions(a: LedgerTransaction, b: LedgerTransaction): number {
  const t = a.occurredAt.getTime() - b.occurredAt.getTime();
  if (t !== 0) return t;
  const p = samInstantPhase(a) - samInstantPhase(b);
  if (p !== 0) return p;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortTransactions<T extends LedgerTransaction>(txs: Iterable<T>): T[] {
  return [...txs].sort(compareTransactions);
}
