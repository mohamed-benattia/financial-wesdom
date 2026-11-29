import 'server-only';
import { ZERO } from '@fcc/engine';
import { asc, inArray } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { accounts, categories } from '../db/schema';
import { type StoredTransaction, loadLedger } from '../ledger/repository';
import { operationFromTransaction } from '../services/ledger';

export interface TransactionFilter {
  from?: Date;
  to?: Date;
  accountId?: string;
  categoryId?: string;
  type?: string;
  q?: string;
  includeDeleted?: boolean;
  limit?: number;
}

export interface TxLineDTO {
  kind: string;
  accountId: string | null;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  nature: string | null;
  currency: string;
  amount: string;
  quantity: string | null;
}

export interface TxRowDTO {
  id: string;
  occurredAt: string;
  type: string;
  description: string | null;
  payee: string | null;
  notes: string | null;
  status: string;
  source: string;
  version: number;
  deleted: boolean;
  generated: boolean;
  /** Signed amount shown in lists (perspective of the filtered account when there is one). */
  amount: string | null;
  /** Cash-only movement for the perspective account (broker credit excluded) — used for running balances. */
  cashAmount: string | null;
  /** The movement is broker credit/bonus only (not your money). */
  isCredit: boolean;
  currency: string | null;
  /** Neutral display (transfers, bonus moves) vs signed income/expense colouring. */
  tone: 'pnl' | 'neutral';
  accountLabel: string;
  categoryLabel: string | null;
  lines: TxLineDTO[];
  /** Pre-filled form for editing (null when the entry is not editable as a simple operation). */
  operation: Record<string, unknown> | null;
}

const NEUTRAL_TYPES = new Set(['TRANSFER', 'DEPOSIT', 'WITHDRAWAL', 'BONUS_CREDIT', 'BONUS_REMOVAL', 'BONUS_CONVERSION', 'BUY', 'SELL', 'ASSET_TRANSFER', 'SPLIT', 'FX_EXCHANGE', 'OPENING_BALANCE']);

export async function listTransactions(db: DbOrTx, filter: TransactionFilter = {}): Promise<{ rows: TxRowDTO[]; total: number; truncated: boolean }> {
  const ledger = await loadLedger(db, {
    ...(filter.from ? { from: filter.from } : {}),
    ...(filter.to ? { to: filter.to } : {}),
    ...(filter.accountId ? { accountIds: [filter.accountId] } : {}),
    includeDeleted: filter.includeDeleted ?? false,
  });
  let list = ledger;
  if (filter.categoryId) list = list.filter((t) => t.lines.some((l) => l.categoryId === filter.categoryId));
  if (filter.type) list = list.filter((t) => t.type === filter.type);
  if (filter.includeDeleted) list = list.filter((t) => t.deletedAt);

  const accountIds = [...new Set(list.flatMap((t) => t.lines.map((l) => l.accountId).filter(Boolean) as string[]))];
  const accountRows = accountIds.length ? await db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(inArray(accounts.id, accountIds)) : [];
  const accountName = new Map(accountRows.map((a) => [a.id, a.name]));
  const catRows = await db.select({ id: categories.id, name: categories.name, parentId: categories.parentId }).from(categories).orderBy(asc(categories.name));
  const catById = new Map(catRows.map((c) => [c.id, c]));
  const catLabel = (id: string) => {
    const c = catById.get(id);
    if (!c) return id;
    const parent = c.parentId ? catById.get(c.parentId) : undefined;
    return parent ? `${parent.name} › ${c.name}` : c.name;
  };

  let rows = list.map((t) => toRow(t, filter.accountId, accountName, catLabel));
  if (filter.q) {
    const q = filter.q.toLowerCase();
    rows = rows.filter((r) =>
      [r.description, r.payee, r.notes, r.accountLabel, r.categoryLabel, r.type].some((x) => x && x.toLowerCase().includes(q)),
    );
  }
  rows.reverse(); // newest first
  const limit = filter.limit ?? 300;
  return { rows: rows.slice(0, limit), total: rows.length, truncated: rows.length > limit };
}

function toRow(t: StoredTransaction, perspective: string | undefined, accountName: Map<string, string>, catLabel: (id: string) => string): TxRowDTO {
  const lines: TxLineDTO[] = t.lines.map((l) => ({
    kind: l.kind,
    accountId: l.accountId ?? null,
    accountName: l.accountId ? (accountName.get(l.accountId) ?? null) : null,
    categoryId: l.categoryId ?? null,
    categoryName: l.categoryId ? catLabel(l.categoryId) : null,
    nature: l.nature ?? null,
    currency: l.currency,
    amount: l.amount.toFixed(),
    quantity: l.quantity ? l.quantity.toFixed() : null,
  }));
  const accountLines = t.lines.filter((l) => l.kind !== 'CATEGORY');
  const cashLines = t.lines.filter((l) => l.kind === 'CASH' || l.kind === 'CREDIT');

  let amount: string | null = null;
  let cashAmount: string | null = null;
  let currency: string | null = null;
  let isCredit = false;
  if (perspective) {
    const mine = cashLines.filter((l) => l.accountId === perspective);
    if (mine.length) {
      currency = mine[0]!.currency;
      amount = mine.filter((l) => l.currency === currency).reduce((a, l) => a.plus(l.amount), ZERO).toFixed();
      cashAmount = mine.filter((l) => l.kind === 'CASH' && l.currency === currency).reduce((a, l) => a.plus(l.amount), ZERO).toFixed();
      isCredit = mine.every((l) => l.kind === 'CREDIT');
    }
  } else if (NEUTRAL_TYPES.has(t.type)) {
    const positive = cashLines.find((l) => l.amount.greaterThan(0)) ?? accountLines.find((l) => l.amount.greaterThan(0));
    if (positive) {
      amount = positive.amount.toFixed();
      currency = positive.currency;
    }
  } else if (cashLines[0]) {
    currency = cashLines[0].currency;
    amount = cashLines.filter((l) => l.currency === currency).reduce((a, l) => a.plus(l.amount), ZERO).toFixed();
  }

  const names = [...new Set(accountLines.map((l) => (l.accountId ? (accountName.get(l.accountId) ?? '?') : '?')))];
  const transferLike = t.type === 'TRANSFER' || t.type === 'DEPOSIT' || t.type === 'WITHDRAWAL';
  const from = cashLines.find((l) => l.amount.lessThan(0));
  const to = cashLines.find((l) => l.amount.greaterThan(0));
  const accountLabel =
    transferLike && from && to && from.accountId !== to.accountId
      ? `${accountName.get(from.accountId!) ?? '?'} → ${accountName.get(to.accountId!) ?? '?'}`
      : names.join(', ');
  const cat = t.lines.find((l) => l.kind === 'CATEGORY');
  return {
    id: t.id,
    occurredAt: t.occurredAt.toISOString(),
    type: t.type,
    description: t.meta.description ?? null,
    payee: t.meta.payee ?? null,
    notes: t.meta.notes ?? null,
    status: t.meta.status,
    source: t.meta.source,
    version: t.version,
    deleted: !!t.deletedAt,
    generated: !!t.meta.fillId,
    amount,
    cashAmount,
    currency,
    isCredit: isCredit || (!perspective && cashLines.length > 0 && cashLines.every((l) => l.kind === 'CREDIT')),
    tone: (NEUTRAL_TYPES.has(t.type) && !perspective) || isCredit || t.type.startsWith('BONUS') ? 'neutral' : 'pnl',
    accountLabel,
    categoryLabel: cat?.categoryId ? catLabel(cat.categoryId) : null,
    lines,
    operation: t.deletedAt ? null : (operationFromTransaction(t) as Record<string, unknown> | null),
  };
}
