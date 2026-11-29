import {
  type CategoryNature,
  type LedgerLine,
  type LedgerTransaction,
  type TransactionType,
  assertValidTransaction,
  dec,
  toPlain,
} from '@fcc/engine';
import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { categories, transactionLines, transactions } from '../db/schema';
import { type ServiceContext, ServiceError, audit } from '../services/context';

export interface TransactionMeta {
  description?: string | null;
  payee?: string | null;
  notes?: string | null;
  status?: 'CLEARED' | 'PENDING';
  source?: 'MANUAL' | 'IMPORT' | 'RECURRING' | 'SYSTEM';
  importBatchId?: string | null;
  dedupeKey?: string | null;
  externalRef?: string | null;
  fillId?: string | null;
  recurringRuleId?: string | null;
  occurrenceDate?: string | null;
}

/** Ledger transaction as stored, with its metadata. */
export interface StoredTransaction extends LedgerTransaction {
  meta: Required<Pick<TransactionMeta, 'status' | 'source'>> & TransactionMeta;
  createdAt: Date;
  updatedAt: Date;
  version: number;
  deletedAt: Date | null;
  lineCategoryNames?: Record<string, string>;
}

function lineRows(tx: LedgerTransaction) {
  return tx.lines.map((l, i) => ({
    transactionId: tx.id,
    lineNo: i,
    kind: l.kind,
    accountId: l.kind === 'CATEGORY' ? null : (l.accountId ?? null),
    categoryId: l.kind === 'CATEGORY' ? (l.categoryId ?? null) : null,
    currency: l.currency,
    amount: toPlain(l.amount),
    amountBase: l.amountBase ? toPlain(l.amountBase) : null,
    assetId: l.assetId ?? null,
    quantity: l.quantity ? toPlain(l.quantity) : null,
    costBasis: l.costBasis ? toPlain(l.costBasis) : null,
    feeAmount: l.feeAmount ? toPlain(l.feeAmount) : null,
    adjustmentClass: l.adjustmentClass ?? null,
  }));
}

/** Natures of category lines must match the stored categories (the engine trusts them). */
async function assertNatures(db: DbOrTx, tx: LedgerTransaction): Promise<void> {
  const ids = [...new Set(tx.lines.filter((l) => l.kind === 'CATEGORY').map((l) => l.categoryId!))];
  if (ids.length === 0) return;
  const rows = await db.select({ id: categories.id, nature: categories.nature }).from(categories).where(inArray(categories.id, ids));
  const byId = new Map(rows.map((r) => [r.id, r.nature]));
  for (const l of tx.lines) {
    if (l.kind !== 'CATEGORY') continue;
    const stored = byId.get(l.categoryId!);
    if (!stored) throw new ServiceError('CATEGORY_NOT_FOUND', `Category ${l.categoryId} does not exist`);
    if (stored !== l.nature) {
      throw new ServiceError('CATEGORY_NATURE_MISMATCH', `Category ${l.categoryId} is ${stored}, not ${l.nature}`);
    }
  }
}

/** Insert a validated engine transaction (header + lines) and audit it. */
export async function insertTransaction(ctx: ServiceContext, tx: LedgerTransaction, meta: TransactionMeta = {}): Promise<void> {
  assertValidTransaction(tx);
  await assertNatures(ctx.db, tx);
  await ctx.db.insert(transactions).values({
    id: tx.id,
    occurredAt: tx.occurredAt,
    type: tx.type,
    description: meta.description ?? tx.description ?? null,
    payee: meta.payee ?? null,
    notes: meta.notes ?? null,
    status: meta.status ?? 'CLEARED',
    source: meta.source ?? 'MANUAL',
    importBatchId: meta.importBatchId ?? null,
    dedupeKey: meta.dedupeKey ?? null,
    externalRef: meta.externalRef ?? null,
    fillId: meta.fillId ?? null,
    recurringRuleId: meta.recurringRuleId ?? null,
    occurrenceDate: meta.occurrenceDate ?? null,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  await ctx.db.insert(transactionLines).values(lineRows(tx));
  await audit(ctx, 'transaction', tx.id, 'CREATE', null, { type: tx.type, occurredAt: tx.occurredAt, lines: tx.lines, meta });
}

/** Replace the content of an existing transaction (lines rewritten atomically, version bumped). */
export async function replaceTransaction(ctx: ServiceContext, tx: LedgerTransaction, meta: TransactionMeta, expectedVersion?: number): Promise<void> {
  assertValidTransaction(tx);
  await assertNatures(ctx.db, tx);
  const before = await getTransaction(ctx.db, tx.id);
  if (!before || before.deletedAt) throw new ServiceError('NOT_FOUND', 'Transaction not found', { status: 404 });
  if (expectedVersion !== undefined && before.version !== expectedVersion) {
    throw new ServiceError('CONFLICT', 'This transaction was modified elsewhere; reload and try again', { status: 409 });
  }
  await ctx.db.delete(transactionLines).where(eq(transactionLines.transactionId, tx.id));
  await ctx.db
    .update(transactions)
    .set({
      occurredAt: tx.occurredAt,
      type: tx.type,
      description: meta.description ?? tx.description ?? null,
      payee: meta.payee ?? null,
      notes: meta.notes ?? null,
      status: meta.status ?? before.meta.status,
      updatedAt: ctx.now,
      version: before.version + 1,
    })
    .where(eq(transactions.id, tx.id));
  await ctx.db.insert(transactionLines).values(lineRows(tx));
  await audit(ctx, 'transaction', tx.id, 'UPDATE', { lines: before.lines, occurredAt: before.occurredAt, meta: before.meta }, { lines: tx.lines, occurredAt: tx.occurredAt, meta });
}

export async function softDeleteTransaction(ctx: ServiceContext, id: string): Promise<void> {
  const before = await getTransaction(ctx.db, id);
  if (!before || before.deletedAt) throw new ServiceError('NOT_FOUND', 'Transaction not found', { status: 404 });
  await ctx.db.update(transactions).set({ deletedAt: ctx.now, updatedAt: ctx.now, version: before.version + 1 }).where(eq(transactions.id, id));
  await audit(ctx, 'transaction', id, 'DELETE', { type: before.type, lines: before.lines }, null);
}

export async function restoreTransaction(ctx: ServiceContext, id: string): Promise<void> {
  const before = await getTransaction(ctx.db, id);
  if (!before?.deletedAt) throw new ServiceError('NOT_FOUND', 'Deleted transaction not found', { status: 404 });
  await ctx.db.update(transactions).set({ deletedAt: null, updatedAt: ctx.now, version: before.version + 1 }).where(eq(transactions.id, id));
  await audit(ctx, 'transaction', id, 'RESTORE', null, { type: before.type });
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface LedgerFilter {
  /** Only transactions with at least one line on these accounts. */
  accountIds?: string[];
  from?: Date;
  to?: Date;
  includeDeleted?: boolean;
  ids?: string[];
}

/** Load transactions (with lines and category natures) in engine format, chronological. */
export async function loadLedger(db: DbOrTx, filter: LedgerFilter = {}): Promise<StoredTransaction[]> {
  const conds = [];
  if (!filter.includeDeleted) conds.push(isNull(transactions.deletedAt));
  if (filter.from) conds.push(gte(transactions.occurredAt, filter.from));
  if (filter.to) conds.push(lte(transactions.occurredAt, filter.to));
  if (filter.ids) conds.push(inArray(transactions.id, filter.ids.length ? filter.ids : ['00000000-0000-0000-0000-000000000000']));
  if (filter.accountIds) {
    const ids = filter.accountIds.length ? filter.accountIds : ['00000000-0000-0000-0000-000000000000'];
    conds.push(
      inArray(
        transactions.id,
        db.select({ id: transactionLines.transactionId }).from(transactionLines).where(inArray(transactionLines.accountId, ids)),
      ),
    );
  }
  const headers = await db
    .select()
    .from(transactions)
    .where(conds.length ? and(...conds) : sql`true`)
    .orderBy(asc(transactions.occurredAt), asc(transactions.id));
  if (headers.length === 0) return [];

  const lines: Array<typeof transactionLines.$inferSelect & { nature: string | null; categoryName: string | null }> = [];
  const CHUNK = 5000;
  for (let i = 0; i < headers.length; i += CHUNK) {
    const ids = headers.slice(i, i + CHUNK).map((h) => h.id);
    const rows = await db
      .select({ line: transactionLines, nature: categories.nature, categoryName: categories.name })
      .from(transactionLines)
      .leftJoin(categories, eq(categories.id, transactionLines.categoryId))
      .where(inArray(transactionLines.transactionId, ids))
      .orderBy(asc(transactionLines.transactionId), asc(transactionLines.lineNo));
    for (const r of rows) lines.push({ ...r.line, nature: r.nature, categoryName: r.categoryName });
  }
  const byTx = new Map<string, typeof lines>();
  for (const l of lines) {
    const list = byTx.get(l.transactionId) ?? [];
    list.push(l);
    byTx.set(l.transactionId, list);
  }

  return headers.map((h) => {
    const ls = byTx.get(h.id) ?? [];
    const names: Record<string, string> = {};
    const engineLines: LedgerLine[] = ls.map((l) => {
      if (l.categoryId && l.categoryName) names[l.categoryId] = l.categoryName;
      return {
        kind: l.kind,
        accountId: l.accountId,
        categoryId: l.categoryId,
        nature: (l.nature as CategoryNature | null) ?? null,
        adjustmentClass: l.adjustmentClass ?? null,
        currency: l.currency,
        amount: dec(l.amount),
        amountBase: l.amountBase === null ? null : dec(l.amountBase),
        assetId: l.assetId,
        quantity: l.quantity === null ? null : dec(l.quantity),
        costBasis: l.costBasis === null ? null : dec(l.costBasis),
        feeAmount: l.feeAmount === null ? null : dec(l.feeAmount),
      };
    });
    return {
      id: h.id,
      occurredAt: h.occurredAt,
      type: h.type as TransactionType,
      description: h.description,
      lines: engineLines,
      meta: {
        description: h.description,
        payee: h.payee,
        notes: h.notes,
        status: h.status as 'CLEARED' | 'PENDING',
        source: h.source,
        importBatchId: h.importBatchId,
        dedupeKey: h.dedupeKey,
        externalRef: h.externalRef,
        fillId: h.fillId,
        recurringRuleId: h.recurringRuleId,
        occurrenceDate: h.occurrenceDate,
      },
      createdAt: h.createdAt,
      updatedAt: h.updatedAt,
      version: h.version,
      deletedAt: h.deletedAt,
      lineCategoryNames: names,
    };
  });
}

export async function getTransaction(db: DbOrTx, id: string): Promise<StoredTransaction | null> {
  const rows = await loadLedger(db, { ids: [id], includeDeleted: true });
  return rows[0] ?? null;
}
