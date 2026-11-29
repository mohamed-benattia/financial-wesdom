import { type Dec, ZERO } from '../core/decimal';
import { EngineError } from '../core/errors';
import type { AdjustmentClass, CategoryNature, LedgerLine, LedgerTransaction, TransactionType } from './types';
import { assertValidTransaction } from './validate';

/**
 * Transaction factories: the ONLY place where business operations are translated
 * into ledger lines. Amount parameters are positive magnitudes unless documented
 * as signed; the factory applies the accounting signs.
 */
export interface TxBase {
  id: string;
  occurredAt: Date;
  description?: string | null;
}

function build(base: TxBase, type: TransactionType, lines: LedgerLine[]): LedgerTransaction {
  const tx: LedgerTransaction = {
    id: base.id,
    occurredAt: base.occurredAt,
    type,
    lines: lines.filter((l) => l.kind === 'ASSET' || !l.amount.isZero() || (type === 'TRADE_PNL' && l.kind === 'CASH')),
    description: base.description ?? null,
  };
  assertValidTransaction(tx);
  return tx;
}

function positive(name: string, v: Dec): Dec {
  if (!v.greaterThan(0)) throw new EngineError('INVALID_AMOUNT', `${name} must be > 0 (got ${v.toFixed()})`);
  return v;
}

function nonNegative(name: string, v: Dec): Dec {
  if (v.lessThan(0)) throw new EngineError('INVALID_AMOUNT', `${name} must be >= 0 (got ${v.toFixed()})`);
  return v;
}

const cash = (accountId: string, currency: string, amount: Dec, amountBase?: Dec | null): LedgerLine => ({
  kind: 'CASH',
  accountId,
  currency,
  amount,
  amountBase: amountBase ?? null,
});

const credit = (accountId: string, currency: string, amount: Dec): LedgerLine => ({
  kind: 'CREDIT',
  accountId,
  currency,
  amount,
});

const cat = (
  categoryId: string,
  nature: CategoryNature,
  currency: string,
  amount: Dec,
  extra: Partial<LedgerLine> = {},
): LedgerLine => ({ kind: 'CATEGORY', categoryId, nature, currency, amount, ...extra });

// ---------------------------------------------------------------------------
// Cash: opening balances, income, expenses, transfers
// ---------------------------------------------------------------------------

/** Starting balance of an account when tracking begins (signed: negative for liabilities). */
export function openingBalance(
  p: TxBase & { accountId: string; currency: string; amount: Dec; openingCategoryId: string },
): LedgerTransaction {
  return build(p, 'OPENING_BALANCE', [
    cash(p.accountId, p.currency, p.amount),
    cat(p.openingCategoryId, 'OPENING', p.currency, p.amount.negated()),
  ]);
}

/** Opening position in an asset (quantity at a declared opening value; optional historical cost basis). */
export function openingPosition(
  p: TxBase & {
    accountId: string;
    assetId: string;
    quantity: Dec;
    currency: string;
    /** Value booked as starting capital (normally market value at the ledger start date). */
    openingValue: Dec;
    /** Historical acquisition cost (PRU × quantity), if known. Defaults to openingValue. */
    costBasis?: Dec | null;
    openingCategoryId: string;
  },
): LedgerTransaction {
  positive('quantity', p.quantity);
  positive('openingValue', p.openingValue);
  return build(p, 'OPENING_BALANCE', [
    {
      kind: 'ASSET',
      accountId: p.accountId,
      assetId: p.assetId,
      quantity: p.quantity,
      currency: p.currency,
      amount: p.openingValue,
      costBasis: p.costBasis ?? null,
    },
    cat(p.openingCategoryId, 'OPENING', p.currency, p.openingValue.negated()),
  ]);
}

/** Income received into an account (salary, Airbnb, employer contribution …). */
export function income(
  p: TxBase & {
    accountId: string;
    categoryId: string;
    currency: string;
    amount: Dec;
    nature?: Extract<CategoryNature, 'INCOME' | 'EMPLOYER_CONTRIBUTION' | 'INVESTMENT_INCOME'>;
  },
): LedgerTransaction {
  positive('amount', p.amount);
  const nature = p.nature ?? 'INCOME';
  const type: TransactionType =
    nature === 'EMPLOYER_CONTRIBUTION' ? 'EMPLOYER_CONTRIBUTION' : nature === 'INVESTMENT_INCOME' ? 'INTEREST' : 'INCOME';
  return build(p, type, [cash(p.accountId, p.currency, p.amount), cat(p.categoryId, nature, p.currency, p.amount.negated())]);
}

/**
 * Income split across several of your accounts in one event, e.g. salary paid
 * partly to the bank and partly to the PEG by payroll deduction.
 */
export function splitIncome(
  p: TxBase & {
    categoryId: string;
    currency: string;
    legs: Array<{ accountId: string; amount: Dec }>;
    nature?: Extract<CategoryNature, 'INCOME' | 'EMPLOYER_CONTRIBUTION'>;
  },
): LedgerTransaction {
  if (p.legs.length === 0) throw new EngineError('INVALID_SPLIT_INCOME', 'At least one leg required');
  let total = ZERO;
  const lines: LedgerLine[] = p.legs.map((leg) => {
    positive('leg amount', leg.amount);
    total = total.plus(leg.amount);
    return cash(leg.accountId, p.currency, leg.amount);
  });
  lines.push(cat(p.categoryId, p.nature ?? 'INCOME', p.currency, total.negated()));
  return build(p, 'INCOME', lines);
}

/** Expense paid from an account. */
export function expense(
  p: TxBase & {
    accountId: string;
    categoryId: string;
    currency: string;
    amount: Dec;
    nature?: Extract<CategoryNature, 'EXPENSE' | 'TAX'>;
  },
): LedgerTransaction {
  positive('amount', p.amount);
  const nature = p.nature ?? 'EXPENSE';
  return build(p, nature === 'TAX' ? 'TAX' : 'EXPENSE', [
    cash(p.accountId, p.currency, p.amount.negated()),
    cat(p.categoryId, nature, p.currency, p.amount),
  ]);
}

/** Refund of an expense: reduces the expense category (it is NOT income). */
export function refund(
  p: TxBase & { accountId: string; categoryId: string; currency: string; amount: Dec },
): LedgerTransaction {
  positive('amount', p.amount);
  return build(p, 'REFUND', [cash(p.accountId, p.currency, p.amount), cat(p.categoryId, 'EXPENSE', p.currency, p.amount.negated())]);
}

/**
 * Transfer between two of YOUR accounts (bank → Livret A, bank → broker, broker → bank).
 * Cross-currency transfers carry the executed rate through amountBase:
 *  - if one side is in the base currency, that side's amount is the base amount;
 *  - otherwise `baseAmount` must be supplied.
 * `type` lets the caller label it DEPOSIT/WITHDRAWAL for a broker; accounting is identical.
 */
export function transfer(
  p: TxBase & {
    fromAccountId: string;
    toAccountId: string;
    currency: string;
    amount: Dec;
    toCurrency?: string;
    toAmount?: Dec;
    baseCurrency?: string;
    baseAmount?: Dec;
    type?: Extract<TransactionType, 'TRANSFER' | 'DEPOSIT' | 'WITHDRAWAL'>;
  },
): LedgerTransaction {
  positive('amount', p.amount);
  if (p.fromAccountId === p.toAccountId) {
    throw new EngineError('SAME_ACCOUNT_TRANSFER', 'Use fxExchange for conversions inside one account');
  }
  const type = p.type ?? 'TRANSFER';
  const toCurrency = p.toCurrency ?? p.currency;
  if (toCurrency === p.currency) {
    if (p.toAmount && !p.toAmount.equals(p.amount)) {
      throw new EngineError('INVALID_TRANSFER', 'Same-currency transfer with different amounts: book the fee separately');
    }
    return build(p, type, [cash(p.fromAccountId, p.currency, p.amount.negated()), cash(p.toAccountId, p.currency, p.amount)]);
  }
  const toAmount = positive('toAmount', p.toAmount ?? ZERO);
  const base = resolveBaseAmount(p.currency, p.amount, toCurrency, toAmount, p.baseCurrency, p.baseAmount);
  return build(p, type, [
    cash(p.fromAccountId, p.currency, p.amount.negated(), base.negated()),
    cash(p.toAccountId, toCurrency, toAmount, base),
  ]);
}

function resolveBaseAmount(
  fromCurrency: string,
  fromAmount: Dec,
  toCurrency: string,
  toAmount: Dec,
  baseCurrency: string | undefined,
  baseAmount: Dec | undefined,
): Dec {
  if (!baseCurrency) throw new EngineError('BASE_CURRENCY_REQUIRED', 'baseCurrency is required for cross-currency entries');
  if (fromCurrency === baseCurrency) return fromAmount;
  if (toCurrency === baseCurrency) return toAmount;
  if (!baseAmount) {
    throw new EngineError('BASE_AMOUNT_REQUIRED', `baseAmount (in ${baseCurrency}) required for ${fromCurrency}→${toCurrency}`);
  }
  return positive('baseAmount', baseAmount);
}

/** Money arriving from / leaving to an account you do not track in the app. */
export function externalTransfer(
  p: TxBase & {
    accountId: string;
    categoryId: string;
    currency: string;
    amount: Dec;
    direction: 'IN' | 'OUT';
  },
): LedgerTransaction {
  positive('amount', p.amount);
  const signed = p.direction === 'IN' ? p.amount : p.amount.negated();
  return build(p, p.direction === 'IN' ? 'DEPOSIT' : 'WITHDRAWAL', [
    cash(p.accountId, p.currency, signed),
    cat(p.categoryId, 'EXTERNAL_TRANSFER', p.currency, signed.negated()),
  ]);
}

/** Currency conversion inside one account at the executed rate (both legs valued at the same base amount). */
export function fxExchange(
  p: TxBase & {
    accountId: string;
    fromCurrency: string;
    fromAmount: Dec;
    toCurrency: string;
    toAmount: Dec;
    baseCurrency: string;
    baseAmount?: Dec;
  },
): LedgerTransaction {
  positive('fromAmount', p.fromAmount);
  positive('toAmount', p.toAmount);
  if (p.fromCurrency === p.toCurrency) throw new EngineError('INVALID_FX', 'Currencies must differ');
  const base = resolveBaseAmount(p.fromCurrency, p.fromAmount, p.toCurrency, p.toAmount, p.baseCurrency, p.baseAmount);
  return build(p, 'FX_EXCHANGE', [
    cash(p.accountId, p.fromCurrency, p.fromAmount.negated(), base.negated()),
    cash(p.accountId, p.toCurrency, p.toAmount, base),
  ]);
}

// ---------------------------------------------------------------------------
// Broker bonus (credit) — never your money, never performance
// ---------------------------------------------------------------------------

export function bonusCredit(
  p: TxBase & { accountId: string; bonusCategoryId: string; currency: string; amount: Dec },
): LedgerTransaction {
  positive('amount', p.amount);
  return build(p, 'BONUS_CREDIT', [
    credit(p.accountId, p.currency, p.amount),
    cat(p.bonusCategoryId, 'BONUS', p.currency, p.amount.negated()),
  ]);
}

export function bonusRemoval(
  p: TxBase & { accountId: string; bonusCategoryId: string; currency: string; amount: Dec },
): LedgerTransaction {
  positive('amount', p.amount);
  return build(p, 'BONUS_REMOVAL', [
    credit(p.accountId, p.currency, p.amount.negated()),
    cat(p.bonusCategoryId, 'BONUS', p.currency, p.amount),
  ]);
}

/** Bonus credit becoming withdrawable cash: a third-party flow, not trading profit. */
export function bonusConversion(
  p: TxBase & { accountId: string; currency: string; amount: Dec },
): LedgerTransaction {
  positive('amount', p.amount);
  return build(p, 'BONUS_CONVERSION', [credit(p.accountId, p.currency, p.amount.negated()), cash(p.accountId, p.currency, p.amount)]);
}

// ---------------------------------------------------------------------------
// Trading (CFD / margin accounts)
// ---------------------------------------------------------------------------

/**
 * Realised result of a closing fill as reported by the broker.
 * grossPnl, commission and swap are SIGNED as they affect the balance
 * (MT4/MT5 convention: commission −3.50, swap −1.20 or +0.40).
 * Returns null when every component is zero (nothing to book).
 */
export function tradeResult(
  p: TxBase & {
    accountId: string;
    currency: string;
    grossPnl: Dec;
    commission?: Dec;
    swap?: Dec;
    pnlCategoryId: string;
    commissionCategoryId: string;
    swapCategoryId: string;
  },
): LedgerTransaction | null {
  const commission = p.commission ?? ZERO;
  const swap = p.swap ?? ZERO;
  if (p.grossPnl.isZero() && commission.isZero() && swap.isZero()) return null;
  const net = p.grossPnl.plus(commission).plus(swap);
  return build(p, 'TRADE_PNL', [
    cash(p.accountId, p.currency, net),
    cat(p.pnlCategoryId, 'TRADING_PNL', p.currency, p.grossPnl.negated()),
    cat(p.commissionCategoryId, 'TRADING_COMMISSION', p.currency, commission.negated()),
    cat(p.swapCategoryId, 'TRADING_SWAP', p.currency, swap.negated()),
  ]);
}

/** Stand-alone commission or swap not attached to a closing fill (signed as it affects the balance). */
export function tradingCharge(
  p: TxBase & { accountId: string; currency: string; amount: Dec; categoryId: string; kind: 'COMMISSION' | 'SWAP' },
): LedgerTransaction {
  if (p.amount.isZero()) throw new EngineError('INVALID_AMOUNT', 'amount must not be zero');
  return build(p, p.kind, [
    cash(p.accountId, p.currency, p.amount),
    cat(p.categoryId, p.kind === 'COMMISSION' ? 'TRADING_COMMISSION' : 'TRADING_SWAP', p.currency, p.amount.negated()),
  ]);
}

// ---------------------------------------------------------------------------
// Investments
// ---------------------------------------------------------------------------

/** Purchase: cash → holding. Fees are capitalised into the consideration (cost basis). Not an expense. */
export function buy(
  p: TxBase & { accountId: string; assetId: string; quantity: Dec; price: Dec; fees?: Dec; currency: string },
): LedgerTransaction {
  positive('quantity', p.quantity);
  nonNegative('price', p.price);
  const fees = nonNegative('fees', p.fees ?? ZERO);
  const total = p.quantity.times(p.price).plus(fees);
  return build(p, 'BUY', [
    cash(p.accountId, p.currency, total.negated()),
    {
      kind: 'ASSET',
      accountId: p.accountId,
      assetId: p.assetId,
      quantity: p.quantity,
      currency: p.currency,
      amount: total,
      feeAmount: fees.isZero() ? null : fees,
    },
  ]);
}

/** Sale: holding → cash, net of fees. Not income: only the realised gain (derived) is performance. */
export function sell(
  p: TxBase & { accountId: string; assetId: string; quantity: Dec; price: Dec; fees?: Dec; currency: string },
): LedgerTransaction {
  positive('quantity', p.quantity);
  nonNegative('price', p.price);
  const fees = nonNegative('fees', p.fees ?? ZERO);
  const net = p.quantity.times(p.price).minus(fees);
  return build(p, 'SELL', [
    cash(p.accountId, p.currency, net),
    {
      kind: 'ASSET',
      accountId: p.accountId,
      assetId: p.assetId,
      quantity: p.quantity.negated(),
      currency: p.currency,
      amount: net.negated(),
      feeAmount: fees.isZero() ? null : fees,
    },
  ]);
}

/** Dividend or interest; optional withholding tax booked as TAX (performance cost of the investment). */
export function investmentIncome(
  p: TxBase & {
    accountId: string;
    categoryId: string;
    currency: string;
    grossAmount: Dec;
    withholdingTax?: Dec;
    withholdingCategoryId?: string;
    kind: 'DIVIDEND' | 'INTEREST';
  },
): LedgerTransaction {
  positive('grossAmount', p.grossAmount);
  const tax = nonNegative('withholdingTax', p.withholdingTax ?? ZERO);
  if (!tax.isZero() && !p.withholdingCategoryId) {
    throw new EngineError('CATEGORY_REQUIRED', 'withholdingCategoryId required when withholdingTax > 0');
  }
  const lines: LedgerLine[] = [
    cash(p.accountId, p.currency, p.grossAmount.minus(tax)),
    cat(p.categoryId, 'INVESTMENT_INCOME', p.currency, p.grossAmount.negated()),
  ];
  if (!tax.isZero()) lines.push(cat(p.withholdingCategoryId!, 'INVESTMENT_COST', p.currency, tax));
  return build(p, p.kind, lines);
}

/** Account/custody fee not tied to a trade (performance cost). */
export function investmentFee(
  p: TxBase & { accountId: string; categoryId: string; currency: string; amount: Dec },
): LedgerTransaction {
  positive('amount', p.amount);
  return build(p, 'FEE', [cash(p.accountId, p.currency, p.amount.negated()), cat(p.categoryId, 'INVESTMENT_COST', p.currency, p.amount)]);
}

/**
 * Move units between two of your accounts (exchange → wallet). Lots and cost basis
 * carry over (not a sale). `quantityReceived` < `quantitySent` models a network fee
 * paid in kind; its cost stays capitalised in the received units.
 * `marketValue` (of the quantity received) is the consideration used to measure each
 * account's flows; it must be supplied (from a price) — the service flags it if estimated.
 */
export function assetTransfer(
  p: TxBase & {
    fromAccountId: string;
    toAccountId: string;
    assetId: string;
    quantitySent: Dec;
    quantityReceived?: Dec;
    marketValue: Dec;
    currency: string;
  },
): LedgerTransaction {
  positive('quantitySent', p.quantitySent);
  const received = p.quantityReceived ?? p.quantitySent;
  positive('quantityReceived', received);
  if (received.greaterThan(p.quantitySent)) {
    throw new EngineError('INVALID_TRANSFER', 'quantityReceived cannot exceed quantitySent');
  }
  nonNegative('marketValue', p.marketValue);
  if (p.fromAccountId === p.toAccountId) throw new EngineError('SAME_ACCOUNT_TRANSFER', 'Accounts must differ');
  return build(p, 'ASSET_TRANSFER', [
    {
      kind: 'ASSET',
      accountId: p.fromAccountId,
      assetId: p.assetId,
      quantity: p.quantitySent.negated(),
      currency: p.currency,
      amount: p.marketValue.negated(),
    },
    {
      kind: 'ASSET',
      accountId: p.toAccountId,
      assetId: p.assetId,
      quantity: received,
      currency: p.currency,
      amount: p.marketValue,
    },
  ]);
}

/** Units arriving from / leaving to a wallet or broker you do not track (external flow at market value). */
export function externalAssetTransfer(
  p: TxBase & {
    accountId: string;
    assetId: string;
    quantity: Dec;
    marketValue: Dec;
    costBasis?: Dec | null;
    currency: string;
    categoryId: string;
    direction: 'IN' | 'OUT';
  },
): LedgerTransaction {
  positive('quantity', p.quantity);
  nonNegative('marketValue', p.marketValue);
  const sign = p.direction === 'IN' ? 1 : -1;
  return build(p, p.direction === 'IN' ? 'DEPOSIT' : 'WITHDRAWAL', [
    {
      kind: 'ASSET',
      accountId: p.accountId,
      assetId: p.assetId,
      quantity: sign === 1 ? p.quantity : p.quantity.negated(),
      currency: p.currency,
      amount: sign === 1 ? p.marketValue : p.marketValue.negated(),
      costBasis: sign === 1 ? (p.costBasis ?? null) : null,
    },
    cat(p.categoryId, 'EXTERNAL_TRANSFER', p.currency, sign === 1 ? p.marketValue.negated() : p.marketValue),
  ]);
}

/** Stock split / reverse split expressed as the change in units (cost unchanged). */
export function split(
  p: TxBase & { accountId: string; assetId: string; quantityDelta: Dec; currency: string },
): LedgerTransaction {
  if (p.quantityDelta.isZero()) throw new EngineError('INVALID_SPLIT', 'quantityDelta must not be zero');
  return build(p, 'SPLIT', [
    { kind: 'ASSET', accountId: p.accountId, assetId: p.assetId, quantity: p.quantityDelta, currency: p.currency, amount: ZERO },
  ]);
}

/** Staking reward / airdrop / dividend paid in units: income at fair value, which becomes the cost basis. */
export function reward(
  p: TxBase & { accountId: string; assetId: string; quantity: Dec; fairValue: Dec; currency: string; categoryId: string },
): LedgerTransaction {
  positive('quantity', p.quantity);
  if (!p.fairValue.greaterThan(0)) {
    throw new EngineError('FAIR_VALUE_REQUIRED', 'A reward needs a positive fair value to be booked as income');
  }
  return build(p, 'REWARD', [
    { kind: 'ASSET', accountId: p.accountId, assetId: p.assetId, quantity: p.quantity, currency: p.currency, amount: p.fairValue },
    cat(p.categoryId, 'INVESTMENT_INCOME', p.currency, p.fairValue.negated()),
  ]);
}

/** Fee paid in units (e.g. crypto network fee outside a transfer): disposal at market value + cost. */
export function feeInKind(
  p: TxBase & { accountId: string; assetId: string; quantity: Dec; marketValue: Dec; currency: string; categoryId: string },
): LedgerTransaction {
  positive('quantity', p.quantity);
  positive('marketValue', p.marketValue);
  return build(p, 'FEE', [
    {
      kind: 'ASSET',
      accountId: p.accountId,
      assetId: p.assetId,
      quantity: p.quantity.negated(),
      currency: p.currency,
      amount: p.marketValue.negated(),
    },
    cat(p.categoryId, 'INVESTMENT_COST', p.currency, p.marketValue),
  ]);
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

/** Explicit adjustment after comparing with a statement. Signed amount on the account. */
export function adjustment(
  p: TxBase & {
    accountId: string;
    balance: 'CASH' | 'CREDIT';
    currency: string;
    amount: Dec;
    categoryId: string;
    adjustmentClass: AdjustmentClass;
  },
): LedgerTransaction {
  if (p.amount.isZero()) throw new EngineError('INVALID_AMOUNT', 'amount must not be zero');
  const accountLine: LedgerLine =
    p.balance === 'CASH' ? cash(p.accountId, p.currency, p.amount) : credit(p.accountId, p.currency, p.amount);
  return build(p, 'ADJUSTMENT', [
    accountLine,
    cat(p.categoryId, 'ADJUSTMENT', p.currency, p.amount.negated(), { adjustmentClass: p.adjustmentClass }),
  ]);
}
