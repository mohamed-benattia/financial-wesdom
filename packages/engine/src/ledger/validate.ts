import { ZERO, sign } from '../core/decimal';
import { EngineError } from '../core/errors';
import { ALL_NATURES, type LedgerLine, type LedgerTransaction } from './types';

export interface LedgerValidationError {
  code:
    | 'TOO_FEW_LINES'
    | 'MISSING_ACCOUNT'
    | 'UNEXPECTED_ACCOUNT'
    | 'MISSING_CATEGORY'
    | 'UNEXPECTED_CATEGORY'
    | 'MISSING_NATURE'
    | 'INVALID_NATURE'
    | 'ADJUSTMENT_CLASS_ON_NON_ADJUSTMENT'
    | 'MISSING_ASSET'
    | 'MISSING_QUANTITY'
    | 'UNEXPECTED_ASSET'
    | 'ZERO_QUANTITY'
    | 'ZERO_AMOUNT'
    | 'INVALID_CURRENCY'
    | 'UNBALANCED'
    | 'MISSING_BASE_AMOUNT'
    | 'UNBALANCED_BASE'
    | 'BASE_SIGN_MISMATCH'
    | 'INVALID_SPLIT'
    | 'INVALID_COST_BASIS';
  message: string;
  lineIndex?: number;
}

const CURRENCY_RE = /^[A-Z0-9]{2,10}$/;

/**
 * Structural and double-entry validation of a transaction.
 *
 * Balancing rule:
 *  - all lines in one currency  → Σ amount = 0 (exactly)
 *  - several currencies         → every line carries amountBase and Σ amountBase = 0;
 *                                 the executed exchange rate is implied by the legs.
 *
 * Special cases — quantity-only movements with zero consideration may have a single line:
 *  - SPLIT: exactly one ASSET line with zero consideration;
 *  - disposal of dust / worthless holdings (fees ate the proceeds, delisting): ASSET lines whose
 *    consideration totals zero. The lot engine then books a realised loss of the remaining cost.
 */
export function validateTransaction(tx: LedgerTransaction): LedgerValidationError[] {
  const errors: LedgerValidationError[] = [];
  const lines = tx.lines;
  const quantityOnly = lines.length > 0 && lines.every((l) => l.kind === 'ASSET' && l.amount.isZero());

  if (tx.type === 'SPLIT') {
    if (lines.length !== 1 || lines[0]!.kind !== 'ASSET' || !lines[0]!.amount.isZero()) {
      errors.push({ code: 'INVALID_SPLIT', message: 'A split must be exactly one ASSET line with zero consideration' });
    }
  } else if (lines.length < 2 && !quantityOnly) {
    errors.push({ code: 'TOO_FEW_LINES', message: 'A transaction needs at least two lines' });
  }

  lines.forEach((line, i) => errors.push(...validateLine(line, i, tx.type)));
  if (errors.length > 0) return errors;
  if (tx.type === 'SPLIT') return errors;

  const currencies = new Set(lines.map((l) => l.currency));
  if (currencies.size === 1) {
    const total = lines.reduce((acc, l) => acc.plus(l.amount), ZERO);
    if (!total.isZero()) {
      errors.push({ code: 'UNBALANCED', message: `Lines do not balance: Σ = ${total.toFixed()} ${[...currencies][0]}` });
    }
  } else {
    let total = ZERO;
    lines.forEach((l, i) => {
      if (l.amountBase === null || l.amountBase === undefined) {
        errors.push({
          code: 'MISSING_BASE_AMOUNT',
          message: 'Multi-currency transactions need a base-currency amount on every line',
          lineIndex: i,
        });
        return;
      }
      if (sign(l.amount) !== 0 && sign(l.amountBase) !== 0 && sign(l.amount) !== sign(l.amountBase)) {
        errors.push({ code: 'BASE_SIGN_MISMATCH', message: 'amount and amountBase have opposite signs', lineIndex: i });
      }
      total = total.plus(l.amountBase);
    });
    if (errors.length === 0 && !total.isZero()) {
      errors.push({ code: 'UNBALANCED_BASE', message: `Base amounts do not balance: Σ = ${total.toFixed()}` });
    }
  }
  return errors;
}

function validateLine(line: LedgerLine, i: number, type: LedgerTransaction['type']): LedgerValidationError[] {
  const errors: LedgerValidationError[] = [];
  const push = (code: LedgerValidationError['code'], message: string) => errors.push({ code, message, lineIndex: i });

  if (!CURRENCY_RE.test(line.currency)) push('INVALID_CURRENCY', `Invalid currency code "${line.currency}"`);

  if (line.kind === 'CATEGORY') {
    if (!line.categoryId) push('MISSING_CATEGORY', 'Category line without categoryId');
    if (line.accountId) push('UNEXPECTED_ACCOUNT', 'Category line must not reference an account');
    if (!line.nature) push('MISSING_NATURE', 'Category line without nature');
    else if (!ALL_NATURES.includes(line.nature)) push('INVALID_NATURE', `Unknown nature "${line.nature}"`);
    if (line.adjustmentClass && line.nature !== 'ADJUSTMENT') {
      push('ADJUSTMENT_CLASS_ON_NON_ADJUSTMENT', 'adjustmentClass is only valid on ADJUSTMENT lines');
    }
  } else {
    if (!line.accountId) push('MISSING_ACCOUNT', `${line.kind} line without accountId`);
    if (line.categoryId) push('UNEXPECTED_CATEGORY', `${line.kind} line must not reference a category`);
  }

  if (line.kind === 'ASSET') {
    if (!line.assetId) push('MISSING_ASSET', 'ASSET line without assetId');
    if (line.quantity === null || line.quantity === undefined) push('MISSING_QUANTITY', 'ASSET line without quantity');
    else if (line.quantity.isZero()) push('ZERO_QUANTITY', 'ASSET line with zero quantity');
    if (line.costBasis && line.costBasis.lessThan(0)) push('INVALID_COST_BASIS', 'Cost basis cannot be negative');
  } else {
    if (line.assetId || (line.quantity !== null && line.quantity !== undefined)) {
      push('UNEXPECTED_ASSET', `${line.kind} line must not carry asset/quantity`);
    }
    // A trade result keeps its cash line even at zero net (gross P&L exactly offset by
    // commission/swap) so the result stays attributed to its account.
    if (line.amount.isZero() && !(type === 'TRADE_PNL' && line.kind === 'CASH')) push('ZERO_AMOUNT', 'Zero-amount line (omit it instead)');
  }
  return errors;
}

export function assertValidTransaction(tx: LedgerTransaction): void {
  const errors = validateTransaction(tx);
  if (errors.length > 0) {
    const detail = errors.map((e) => (e.lineIndex !== undefined ? `[line ${e.lineIndex}] ` : '') + e.message).join('; ');
    throw new EngineError('INVALID_TRANSACTION', `Invalid transaction ${tx.id}: ${detail}`, { errors });
  }
}
