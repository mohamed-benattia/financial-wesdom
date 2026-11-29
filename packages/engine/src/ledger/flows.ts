import { type Dec, ZERO } from '../core/decimal';
import { MoneyBag } from '../core/money-bag';
import { type AdjustmentClass, type CategoryNature, type LedgerLine, type LedgerTransaction, sortTransactions } from './types';

/**
 * SCOPE-RELATIVE FLOW CLASSIFICATION — the single rule behind every performance figure.
 *
 * A "scope" is a set of your accounts (one broker account, all trading accounts,
 * everything …). For each transaction, the change of in-scope value is explained by
 * its OUT-OF-SCOPE lines: `component = −(out-of-scope line)`. Because every
 * transaction balances, Σ components = in-scope change, always.
 *
 *  - out-of-scope line on another of your accounts → TRANSFER  (external flow for this scope)
 *  - broker CREDIT line                            → CREDIT    (third-party: bonus conversion)
 *  - CATEGORY line                                 → its nature (income, P&L, bonus …)
 *
 * Consequences (non-negotiable rules):
 *  - a bank → broker transfer is a contribution for the broker scope, and produces
 *    nothing at all for a scope containing both accounts (net worth unchanged);
 *  - deposits/withdrawals are never performance; trading P&L always is;
 *  - bonus credit never touches personal value; a bonus converted to cash is a
 *    third-party flow, never performance;
 *  - buying an asset inside the scope (cash ↔ holding) produces no flow and no P&L.
 */
export type FlowBucket = 'TRANSFER' | 'CREDIT' | CategoryNature;
export type FlowClass = 'EXTERNAL' | 'THIRD_PARTY' | 'PERFORMANCE' | 'UNEXPLAINED';

export function flowClassOf(bucket: FlowBucket, adjustmentClass?: AdjustmentClass | null): FlowClass {
  switch (bucket) {
    case 'TRANSFER':
    case 'INCOME':
    case 'EXPENSE':
    case 'EMPLOYER_CONTRIBUTION':
    case 'TAX':
    case 'OPENING':
    case 'EXTERNAL_TRANSFER':
      return 'EXTERNAL';
    case 'CREDIT':
    case 'BONUS':
      return 'THIRD_PARTY';
    case 'INVESTMENT_INCOME':
    case 'INVESTMENT_COST':
    case 'TRADING_PNL':
    case 'TRADING_COMMISSION':
    case 'TRADING_SWAP':
    case 'FX':
      return 'PERFORMANCE';
    case 'ADJUSTMENT':
      switch (adjustmentClass ?? 'UNEXPLAINED') {
        case 'PERFORMANCE':
          return 'PERFORMANCE';
        case 'EXTERNAL':
          return 'EXTERNAL';
        case 'THIRD_PARTY':
          return 'THIRD_PARTY';
        default:
          return 'UNEXPLAINED';
      }
  }
}

/** True for classes that must be removed from value changes when measuring performance. */
export function isFlowForPerformance(flowClass: FlowClass): boolean {
  return flowClass === 'EXTERNAL' || flowClass === 'THIRD_PARTY';
}

export interface ScopeComponent {
  bucket: FlowBucket;
  flowClass: FlowClass;
  /** Currency of `amount` (see scopeEffect for multi-currency handling). */
  currency: string;
  /** Positive = value entering the scope. */
  amount: Dec;
  /**
   * Same component in the base currency at the transaction's EXECUTED rate (multi-currency
   * transactions only, where every line carries amountBase); null otherwise.
   */
  amountBase: Dec | null;
  counterpartAccountId: string | null;
  categoryId: string | null;
}

export interface AssetMove {
  accountId: string;
  assetId: string;
  quantity: Dec;
  amount: Dec;
  currency: string;
}

export interface ScopeEffect {
  transaction: LedgerTransaction;
  /** In-scope value change by currency (CASH lines + ASSET consideration). */
  inScope: MoneyBag;
  /** Explanation of the change: Σ components equals the in-scope change. */
  components: ScopeComponent[];
  /** Holdings movements inside the scope. */
  assetMoves: AssetMove[];
}

export interface ScopeOptions {
  /** Needed to express components of multi-currency transactions. */
  baseCurrency: string;
}

function isInScope(line: LedgerLine, scope: ReadonlySet<string>): boolean {
  return (line.kind === 'CASH' || line.kind === 'ASSET') && !!line.accountId && scope.has(line.accountId);
}

function bucketOf(line: LedgerLine): FlowBucket {
  if (line.kind === 'CATEGORY') return line.nature!;
  if (line.kind === 'CREDIT') return 'CREDIT';
  return 'TRANSFER';
}

function component(line: LedgerLine, currency: string, amount: Dec): ScopeComponent {
  const bucket = bucketOf(line);
  return {
    bucket,
    flowClass: flowClassOf(bucket, line.adjustmentClass),
    currency,
    amount,
    amountBase: line.amountBase !== null && line.amountBase !== undefined ? line.amountBase.negated() : null,
    counterpartAccountId: line.kind === 'CATEGORY' ? null : (line.accountId ?? null),
    categoryId: line.kind === 'CATEGORY' ? (line.categoryId ?? null) : null,
  };
}

/**
 * Effect of one transaction on a scope, or null if it has no in-scope line.
 *
 * Currency of components:
 *  - single-currency transaction → that currency (exact);
 *  - multi-currency, in-scope lines in ONE currency C → components re-expressed in C
 *    using the transaction's own executed rate (Σ in-scope C / Σ in-scope base), so a
 *    EUR → USD deposit is exactly +1,085 USD for the USD broker account;
 *  - otherwise → base currency (from amountBase).
 */
export function scopeEffect(
  tx: LedgerTransaction,
  scope: ReadonlySet<string>,
  options: ScopeOptions,
): ScopeEffect | null {
  const inLines = tx.lines.filter((l) => isInScope(l, scope));
  if (inLines.length === 0) return null;
  const outLines = tx.lines.filter((l) => !isInScope(l, scope));

  const inScope = new MoneyBag();
  const assetMoves: AssetMove[] = [];
  for (const l of inLines) {
    inScope.add(l.currency, l.amount);
    if (l.kind === 'ASSET' && l.assetId && l.quantity) {
      assetMoves.push({
        accountId: l.accountId!,
        assetId: l.assetId,
        quantity: l.quantity,
        amount: l.amount,
        currency: l.currency,
      });
    }
  }

  const currencies = new Set(tx.lines.map((l) => l.currency));
  let components: ScopeComponent[];

  if (currencies.size === 1) {
    const c = tx.lines[0]!.currency;
    components = outLines.map((l) => component(l, c, l.amount.negated()));
  } else {
    const inCurrencies = new Set(inLines.map((l) => l.currency));
    const inBase = inLines.reduce((acc, l) => acc.plus(l.amountBase ?? ZERO), ZERO);
    if (inCurrencies.size === 1 && !inBase.isZero()) {
      const c = inLines[0]!.currency;
      const inTotal = inScope.get(c);
      const factor = inTotal.div(inBase);
      components = outLines.map((l) => component(l, c, (l.amountBase ?? ZERO).negated().times(factor)));
      absorbResidue(components, inTotal);
    } else {
      components = outLines.map((l) => component(l, options.baseCurrency, (l.amountBase ?? ZERO).negated()));
    }
  }

  return { transaction: tx, inScope, components: components.filter((c) => !c.amount.isZero()), assetMoves };
}

/** Make Σ components exactly equal `target` after proportional re-expression (precision residue). */
function absorbResidue(components: ScopeComponent[], target: Dec): void {
  if (components.length === 0) return;
  const total = components.reduce((acc, c) => acc.plus(c.amount), ZERO);
  const residue = target.minus(total);
  if (residue.isZero()) return;
  let largest = components[0]!;
  for (const c of components) if (c.amount.abs().greaterThan(largest.amount.abs())) largest = c;
  largest.amount = largest.amount.plus(residue);
}

/** Chronological effects of many transactions on a scope. */
export function scopeEffects(
  transactions: Iterable<LedgerTransaction>,
  scope: ReadonlySet<string>,
  options: ScopeOptions,
): ScopeEffect[] {
  const out: ScopeEffect[] = [];
  for (const tx of sortTransactions(transactions)) {
    const e = scopeEffect(tx, scope, options);
    if (e) out.push(e);
  }
  return out;
}

export interface FlowSummary {
  /** Σ components by bucket (per currency). */
  byBucket: Map<FlowBucket, MoneyBag>;
  /** Σ components by class (per currency). */
  byClass: Map<FlowClass, MoneyBag>;
  /** EXTERNAL components entering the scope (deposits, transfers in, income, opening balances). */
  contributions: MoneyBag;
  /** EXTERNAL components leaving the scope, as positive amounts. */
  withdrawals: MoneyBag;
  /** THIRD_PARTY components entering / leaving the scope. */
  thirdPartyIn: MoneyBag;
  thirdPartyOut: MoneyBag;
}

export function summarizeEffects(effects: Iterable<ScopeEffect>): FlowSummary {
  const summary: FlowSummary = {
    byBucket: new Map(),
    byClass: new Map(),
    contributions: new MoneyBag(),
    withdrawals: new MoneyBag(),
    thirdPartyIn: new MoneyBag(),
    thirdPartyOut: new MoneyBag(),
  };
  for (const e of effects) {
    for (const c of e.components) {
      bagFor(summary.byBucket, c.bucket).add(c.currency, c.amount);
      bagFor(summary.byClass, c.flowClass).add(c.currency, c.amount);
      if (c.flowClass === 'EXTERNAL') {
        if (c.amount.greaterThan(0)) summary.contributions.add(c.currency, c.amount);
        else summary.withdrawals.add(c.currency, c.amount.negated());
      } else if (c.flowClass === 'THIRD_PARTY') {
        if (c.amount.greaterThan(0)) summary.thirdPartyIn.add(c.currency, c.amount);
        else summary.thirdPartyOut.add(c.currency, c.amount.negated());
      }
    }
  }
  return summary;
}

function bagFor<K>(map: Map<K, MoneyBag>, key: K): MoneyBag {
  let bag = map.get(key);
  if (!bag) {
    bag = new MoneyBag();
    map.set(key, bag);
  }
  return bag;
}
