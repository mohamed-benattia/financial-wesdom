import { type Dec, type LedgerTransaction, type TransactionType, tx as f } from '@fcc/engine';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { accounts, categories } from '../db/schema';
import { type StoredTransaction, type TransactionMeta, getTransaction, insertTransaction, replaceTransaction, restoreTransaction, softDeleteTransaction } from '../ledger/repository';
import { decimalInput, instant, nonZeroDecimal, optionalText, parseInput, positiveDecimal } from '../validation';
import { type ServiceContext, ServiceError, inTransaction, notFound } from './context';
import { getSettings, systemCategories } from './reference';

const common = {
  occurredAt: instant,
  description: optionalText(200),
  payee: optionalText(120),
  notes: optionalText(),
  status: z.enum(['CLEARED', 'PENDING']).optional(),
};

/** Every manual money movement the app supports, as a discriminated union. */
export const operationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('EXPENSE'), accountId: z.uuid(), categoryId: z.uuid(), amount: positiveDecimal, ...common }),
  z.object({ kind: z.literal('INCOME'), accountId: z.uuid(), categoryId: z.uuid(), amount: positiveDecimal, ...common }),
  z.object({ kind: z.literal('REFUND'), accountId: z.uuid(), categoryId: z.uuid(), amount: positiveDecimal, ...common }),
  z.object({
    kind: z.literal('TRANSFER'),
    fromAccountId: z.uuid(),
    toAccountId: z.uuid(),
    amount: positiveDecimal,
    /** Amount received when the destination account uses another currency. */
    toAmount: positiveDecimal.optional(),
    /** Base-currency value when neither account uses the base currency. */
    baseAmount: positiveDecimal.optional(),
    ...common,
  }),
  z.object({ kind: z.literal('EXTERNAL_IN'), accountId: z.uuid(), amount: positiveDecimal, ...common }),
  z.object({ kind: z.literal('EXTERNAL_OUT'), accountId: z.uuid(), amount: positiveDecimal, ...common }),
  z.object({ kind: z.literal('BONUS_CREDIT'), accountId: z.uuid(), amount: positiveDecimal, ...common }),
  z.object({ kind: z.literal('BONUS_REMOVAL'), accountId: z.uuid(), amount: positiveDecimal, ...common }),
  z.object({ kind: z.literal('BONUS_CONVERSION'), accountId: z.uuid(), amount: positiveDecimal, ...common }),
  /** Signed as on the statement: −3.50 commission, +0.40 swap credit. */
  z.object({ kind: z.literal('COMMISSION'), accountId: z.uuid(), amount: nonZeroDecimal, ...common }),
  z.object({ kind: z.literal('SWAP'), accountId: z.uuid(), amount: nonZeroDecimal, ...common }),
  z.object({ kind: z.literal('INTEREST'), accountId: z.uuid(), amount: positiveDecimal, categoryId: z.uuid().optional(), ...common }),
  z.object({
    kind: z.literal('DIVIDEND'),
    accountId: z.uuid(),
    amount: positiveDecimal,
    withholdingTax: decimalInput.optional(),
    categoryId: z.uuid().optional(),
    ...common,
  }),
  z.object({ kind: z.literal('INVESTMENT_FEE'), accountId: z.uuid(), amount: positiveDecimal, categoryId: z.uuid().optional(), ...common }),
  z.object({ kind: z.literal('EMPLOYER_CONTRIBUTION'), accountId: z.uuid(), amount: positiveDecimal, categoryId: z.uuid().optional(), ...common }),
  z.object({
    kind: z.literal('ADJUSTMENT'),
    accountId: z.uuid(),
    balance: z.enum(['CASH', 'CREDIT']).default('CASH'),
    /** Signed amount to add to the account balance. */
    amount: nonZeroDecimal,
    adjustmentClass: z.enum(['PERFORMANCE', 'EXTERNAL', 'THIRD_PARTY', 'UNEXPLAINED']),
    ...common,
  }),
]);
export type OperationInput = z.input<typeof operationSchema>;
export type Operation = z.output<typeof operationSchema>;
export type OperationKind = Operation['kind'];

async function accountOf(ctx: ServiceContext, id: string) {
  const [a] = await ctx.db.select().from(accounts).where(eq(accounts.id, id));
  if (!a) throw notFound('Account');
  if (a.archivedAt) throw new ServiceError('ACCOUNT_ARCHIVED', `Account "${a.name}" is archived`);
  return a;
}

async function categoryOf(ctx: ServiceContext, id: string, allowed: string[]) {
  const [c] = await ctx.db.select().from(categories).where(eq(categories.id, id));
  if (!c) throw notFound('Category');
  if (!allowed.includes(c.nature)) {
    throw new ServiceError('CATEGORY_NATURE', `"${c.name}" is a ${c.nature.toLowerCase().replace('_', ' ')} category: it cannot be used here`, {
      fields: { categoryId: 'Wrong kind of category' },
    });
  }
  return c;
}

/** Build the ledger transaction for an operation (does not persist). */
export async function buildOperation(ctx: ServiceContext, op: Operation, id: string): Promise<LedgerTransaction> {
  const base = { id, occurredAt: op.occurredAt, description: op.description ?? null };
  const sys = await systemCategories(ctx.db);
  switch (op.kind) {
    case 'EXPENSE': {
      const a = await accountOf(ctx, op.accountId);
      const c = await categoryOf(ctx, op.categoryId, ['EXPENSE', 'TAX']);
      return f.expense({ ...base, accountId: a.id, categoryId: c.id, currency: a.currency, amount: op.amount, nature: c.nature as 'EXPENSE' | 'TAX' });
    }
    case 'INCOME': {
      const a = await accountOf(ctx, op.accountId);
      const c = await categoryOf(ctx, op.categoryId, ['INCOME', 'EMPLOYER_CONTRIBUTION']);
      return f.income({ ...base, accountId: a.id, categoryId: c.id, currency: a.currency, amount: op.amount, nature: c.nature as 'INCOME' | 'EMPLOYER_CONTRIBUTION' });
    }
    case 'REFUND': {
      const a = await accountOf(ctx, op.accountId);
      const c = await categoryOf(ctx, op.categoryId, ['EXPENSE']);
      return f.refund({ ...base, accountId: a.id, categoryId: c.id, currency: a.currency, amount: op.amount });
    }
    case 'TRANSFER': {
      const from = await accountOf(ctx, op.fromAccountId);
      const to = await accountOf(ctx, op.toAccountId);
      const settings = await getSettings(ctx.db);
      if (from.currency !== to.currency && !op.toAmount) {
        throw new ServiceError('TO_AMOUNT_REQUIRED', `Enter the amount received in ${to.currency}`, { fields: { toAmount: 'Required for a currency conversion' } });
      }
      const type: TransactionType = to.isTrading && !from.isTrading ? 'DEPOSIT' : from.isTrading && !to.isTrading ? 'WITHDRAWAL' : 'TRANSFER';
      return f.transfer({
        ...base,
        fromAccountId: from.id,
        toAccountId: to.id,
        currency: from.currency,
        amount: op.amount,
        ...(from.currency !== to.currency ? { toCurrency: to.currency, toAmount: op.toAmount!, baseCurrency: settings.baseCurrency } : {}),
        ...(op.baseAmount ? { baseAmount: op.baseAmount } : {}),
        type,
      });
    }
    case 'EXTERNAL_IN':
    case 'EXTERNAL_OUT': {
      const a = await accountOf(ctx, op.accountId);
      return f.externalTransfer({ ...base, accountId: a.id, categoryId: sys.EXTERNAL, currency: a.currency, amount: op.amount, direction: op.kind === 'EXTERNAL_IN' ? 'IN' : 'OUT' });
    }
    case 'BONUS_CREDIT':
    case 'BONUS_REMOVAL': {
      const a = await accountOf(ctx, op.accountId);
      const params = { ...base, accountId: a.id, bonusCategoryId: sys.BONUS, currency: a.currency, amount: op.amount };
      return op.kind === 'BONUS_CREDIT' ? f.bonusCredit(params) : f.bonusRemoval(params);
    }
    case 'BONUS_CONVERSION': {
      const a = await accountOf(ctx, op.accountId);
      return f.bonusConversion({ ...base, accountId: a.id, currency: a.currency, amount: op.amount });
    }
    case 'COMMISSION':
    case 'SWAP': {
      const a = await accountOf(ctx, op.accountId);
      return f.tradingCharge({
        ...base,
        accountId: a.id,
        currency: a.currency,
        amount: op.amount,
        categoryId: op.kind === 'COMMISSION' ? sys.TRADING_COMMISSION : sys.TRADING_SWAP,
        kind: op.kind,
      });
    }
    case 'INTEREST':
    case 'DIVIDEND': {
      const a = await accountOf(ctx, op.accountId);
      const categoryId = op.categoryId ? (await categoryOf(ctx, op.categoryId, ['INVESTMENT_INCOME'])).id : op.kind === 'INTEREST' ? sys.INTEREST : sys.DIVIDENDS;
      const withholding = op.kind === 'DIVIDEND' ? (op.withholdingTax ?? null) : null;
      return f.investmentIncome({
        ...base,
        accountId: a.id,
        categoryId,
        currency: a.currency,
        grossAmount: op.amount,
        ...(withholding && withholding.greaterThan(0) ? { withholdingTax: withholding, withholdingCategoryId: sys.WITHHOLDING_TAX } : {}),
        kind: op.kind,
      });
    }
    case 'INVESTMENT_FEE': {
      const a = await accountOf(ctx, op.accountId);
      const categoryId = op.categoryId ? (await categoryOf(ctx, op.categoryId, ['INVESTMENT_COST'])).id : sys.INVESTMENT_FEES;
      return f.investmentFee({ ...base, accountId: a.id, categoryId, currency: a.currency, amount: op.amount });
    }
    case 'EMPLOYER_CONTRIBUTION': {
      const a = await accountOf(ctx, op.accountId);
      const categoryId = op.categoryId ? (await categoryOf(ctx, op.categoryId, ['EMPLOYER_CONTRIBUTION'])).id : sys.EMPLOYER_CONTRIBUTION;
      return f.income({ ...base, accountId: a.id, categoryId, currency: a.currency, amount: op.amount, nature: 'EMPLOYER_CONTRIBUTION' });
    }
    case 'ADJUSTMENT': {
      const a = await accountOf(ctx, op.accountId);
      return f.adjustment({
        ...base,
        accountId: a.id,
        balance: op.balance,
        currency: a.currency,
        amount: op.amount,
        categoryId: sys.ADJUSTMENT,
        adjustmentClass: op.adjustmentClass,
      });
    }
  }
}

function metaOf(op: Operation, extra: TransactionMeta = {}): TransactionMeta {
  return { description: op.description ?? null, payee: op.payee ?? null, notes: op.notes ?? null, status: op.status ?? 'CLEARED', ...extra };
}

/** Record a new money movement. Returns the transaction id. */
export async function recordOperation(ctx: ServiceContext, raw: OperationInput, extra: TransactionMeta = {}): Promise<string> {
  const op = parseInput(operationSchema, raw);
  return inTransaction(ctx, async (c) => {
    const id = crypto.randomUUID();
    await insertTransaction(c, await buildOperation(c, op, id), metaOf(op, { source: 'MANUAL', ...extra }));
    return id;
  });
}

/** Edit an existing manual operation. Generated entries (trades, imports) are edited at their source. */
export async function updateOperation(ctx: ServiceContext, id: string, raw: OperationInput, expectedVersion?: number): Promise<void> {
  const op = parseInput(operationSchema, raw);
  await inTransaction(ctx, async (c) => {
    const existing = await getTransaction(c.db, id);
    if (!existing || existing.deletedAt) throw notFound('Transaction');
    if (existing.meta.fillId) throw new ServiceError('GENERATED_ENTRY', 'This entry is generated from a trade: edit the trade instead');
    await replaceTransaction(c, await buildOperation(c, op, id), metaOf(op), expectedVersion);
  });
}

export async function deleteOperation(ctx: ServiceContext, id: string): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const existing = await getTransaction(c.db, id);
    if (existing?.meta.fillId) throw new ServiceError('GENERATED_ENTRY', 'This entry is generated from a trade: delete the trade instead');
    await softDeleteTransaction(c, id);
  });
}

export async function restoreOperation(ctx: ServiceContext, id: string): Promise<void> {
  await inTransaction(ctx, (c) => restoreTransaction(c, id));
}

/**
 * Inverse mapping for edit forms: reconstruct the operation input from a stored
 * transaction. Returns null for transaction shapes that are not editable as a simple operation.
 */
export function operationFromTransaction(t: StoredTransaction): (OperationInput & { kind: OperationKind }) | null {
  const cash = t.lines.filter((l) => l.kind === 'CASH');
  const credit = t.lines.find((l) => l.kind === 'CREDIT');
  const cat = t.lines.find((l) => l.kind === 'CATEGORY');
  const common = {
    occurredAt: t.occurredAt.toISOString(),
    description: t.meta.description ?? undefined,
    payee: t.meta.payee ?? undefined,
    notes: t.meta.notes ?? undefined,
    status: t.meta.status,
  };
  const abs = (d: Dec) => d.abs().toFixed();
  switch (t.type) {
    case 'EXPENSE':
    case 'TAX':
      return { kind: 'EXPENSE', accountId: cash[0]!.accountId!, categoryId: cat!.categoryId!, amount: abs(cash[0]!.amount), ...common };
    case 'INCOME':
      if (cash.length !== 1) return null;
      return { kind: 'INCOME', accountId: cash[0]!.accountId!, categoryId: cat!.categoryId!, amount: abs(cash[0]!.amount), ...common };
    case 'EMPLOYER_CONTRIBUTION':
      return { kind: 'EMPLOYER_CONTRIBUTION', accountId: cash[0]!.accountId!, categoryId: cat!.categoryId!, amount: abs(cash[0]!.amount), ...common };
    case 'REFUND':
      return { kind: 'REFUND', accountId: cash[0]!.accountId!, categoryId: cat!.categoryId!, amount: abs(cash[0]!.amount), ...common };
    case 'TRANSFER':
    case 'DEPOSIT':
    case 'WITHDRAWAL': {
      if (cat?.nature === 'EXTERNAL_TRANSFER' && cash.length === 1) {
        return { kind: cash[0]!.amount.greaterThan(0) ? 'EXTERNAL_IN' : 'EXTERNAL_OUT', accountId: cash[0]!.accountId!, amount: abs(cash[0]!.amount), ...common };
      }
      if (cash.length !== 2) return null;
      const from = cash.find((l) => l.amount.lessThan(0))!;
      const to = cash.find((l) => l.amount.greaterThan(0))!;
      return {
        kind: 'TRANSFER',
        fromAccountId: from.accountId!,
        toAccountId: to.accountId!,
        amount: abs(from.amount),
        ...(from.currency !== to.currency ? { toAmount: abs(to.amount) } : {}),
        ...common,
      };
    }
    case 'BONUS_CREDIT':
      return { kind: 'BONUS_CREDIT', accountId: credit!.accountId!, amount: abs(credit!.amount), ...common };
    case 'BONUS_REMOVAL':
      return { kind: 'BONUS_REMOVAL', accountId: credit!.accountId!, amount: abs(credit!.amount), ...common };
    case 'BONUS_CONVERSION':
      return { kind: 'BONUS_CONVERSION', accountId: credit!.accountId!, amount: abs(credit!.amount), ...common };
    case 'COMMISSION':
    case 'SWAP':
      if (t.meta.fillId) return null;
      return { kind: t.type, accountId: cash[0]!.accountId!, amount: cash[0]!.amount.toFixed(), ...common };
    case 'INTEREST':
      return { kind: 'INTEREST', accountId: cash[0]!.accountId!, amount: abs(cat!.amount), categoryId: cat!.categoryId!, ...common };
    case 'DIVIDEND': {
      const tax = t.lines.find((l) => l.kind === 'CATEGORY' && l.nature === 'INVESTMENT_COST');
      const income = t.lines.find((l) => l.kind === 'CATEGORY' && l.nature === 'INVESTMENT_INCOME')!;
      return { kind: 'DIVIDEND', accountId: cash[0]!.accountId!, amount: abs(income.amount), ...(tax ? { withholdingTax: abs(tax.amount) } : {}), categoryId: income.categoryId!, ...common };
    }
    case 'FEE':
      if (t.lines.some((l) => l.kind === 'ASSET')) return null;
      return { kind: 'INVESTMENT_FEE', accountId: cash[0]!.accountId!, amount: abs(cash[0]!.amount), categoryId: cat!.categoryId!, ...common };
    case 'ADJUSTMENT': {
      const line = t.lines.find((l) => l.kind === 'CASH' || l.kind === 'CREDIT')!;
      return {
        kind: 'ADJUSTMENT',
        accountId: line.accountId!,
        balance: line.kind === 'CREDIT' ? 'CREDIT' : 'CASH',
        amount: line.amount.toFixed(),
        adjustmentClass: cat?.adjustmentClass ?? 'UNEXPLAINED',
        ...common,
      };
    }
    default:
      return null;
  }
}

/** Account names for display (id → name). */
export async function accountNames(ctx: ServiceContext, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await ctx.db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(inArray(accounts.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}
