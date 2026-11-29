import { createHash } from 'node:crypto';
import { type Dec, dec, instantFromZoned, isLocalDate, parseDecimal } from '@fcc/engine';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { accounts, fills, importBatches, instruments, positions } from '../db/schema';
import { type ServiceContext, ServiceError, audit, inTransaction } from '../services/context';
import { createPosition, deletePosition } from '../services/trading';

// ---- CSV parsing -------------------------------------------------------------------------------

export interface CsvTable {
  delimiter: string;
  headers: string[];
  rows: string[][];
}

/** RFC 4180-style parser (quotes, escaped quotes, CRLF), delimiter detected from the header line. */
export function parseCsv(text: string): CsvTable {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const counts = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length - 1] as const);
  const delimiter = counts.sort((a, b) => b[1] - a[1])[0]![1] > 0 ? counts[0]![0] : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  const [headers = [], ...body] = rows;
  return { delimiter, headers, rows: body };
}

// ---- column mapping --------------------------------------------------------------------------

export const TRADE_FIELDS = ['ticket', 'symbol', 'direction', 'volume', 'openTime', 'openPrice', 'closeTime', 'closePrice', 'commission', 'swap', 'profit', 'stopLoss', 'takeProfit', 'comment'] as const;
export type TradeField = (typeof TRADE_FIELDS)[number];
export type ColumnMapping = Partial<Record<TradeField, number | null>>;

export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9/&]+/g, ' ').trim();

const SYNONYMS: Record<TradeField, string[]> = {
  ticket: ['ticket', 'position', 'position id', 'order', 'deal', 'id', 'ticket number', 'trade id', 'n ordre'],
  symbol: ['symbol', 'instrument', 'item', 'market', 'asset', 'symbole', 'actif'],
  direction: ['type', 'side', 'direction', 'action', 'buy/sell', 'sens'],
  volume: ['volume', 'lots', 'size', 'quantity', 'qty', 'taille', 'quantite'],
  openTime: ['open time', 'opening time', 'open date', 'entry time', 'time', 'date', 'heure d ouverture', 'date ouverture'],
  openPrice: ['open price', 'opening price', 'entry price', 'price', 'prix d ouverture', 'prix ouverture'],
  closeTime: ['close time', 'closing time', 'close date', 'exit time', 'heure de cloture', 'date cloture'],
  closePrice: ['close price', 'closing price', 'exit price', 'prix de cloture', 'prix cloture'],
  commission: ['commission', 'commissions', 'fee', 'fees', 'frais'],
  swap: ['swap', 'swaps', 'rollover', 'financing', 'overnight', 'storage'],
  profit: ['profit', 'p/l', 'pnl', 'p&l', 'gross profit', 'result', 'resultat', 'gain', 'profit/loss'],
  stopLoss: ['s / l', 's/l', 'sl', 'stop loss'],
  takeProfit: ['t / p', 't/p', 'tp', 'take profit'],
  comment: ['comment', 'comments', 'note', 'commentaire'],
};

/**
 * Suggest a mapping from header names. MetaTrader exports repeat "Time" and "Price" (open, then
 * close): the first occurrence is the opening, the second the closing.
 */
export function suggestMapping(headers: string[]): ColumnMapping {
  const h = headers.map(norm);
  const used = new Set<number>();
  const find = (names: string[], occurrence = 0): number | null => {
    for (const name of names) {
      const hits = h.map((x, i) => (x === name ? i : -1)).filter((i) => i >= 0 && !used.has(i));
      if (hits.length > occurrence) return hits[occurrence]!;
    }
    return null;
  };
  const mapping: ColumnMapping = {};
  const take = (field: TradeField, idx: number | null) => {
    mapping[field] = idx;
    if (idx !== null) used.add(idx);
  };
  // explicit names first, then the ambiguous MetaTrader "Time"/"Price" pairs
  for (const field of ['ticket', 'symbol', 'direction', 'volume', 'commission', 'swap', 'profit', 'stopLoss', 'takeProfit', 'comment'] as const) take(field, find(SYNONYMS[field]));
  take('closeTime', find(SYNONYMS.closeTime.filter((x) => x !== 'time')));
  take('closePrice', find(SYNONYMS.closePrice));
  take('openTime', find(SYNONYMS.openTime));
  take('openPrice', find(SYNONYMS.openPrice));
  if (mapping.closeTime == null) take('closeTime', find(['time']));
  if (mapping.closePrice == null) take('closePrice', find(['price']));
  return mapping;
}

// ---- row interpretation ----------------------------------------------------------------------

export interface TradeImportOptions {
  accountId: string;
  mapping: ColumnMapping;
  decimalSeparator: '.' | ',';
  dateOrder: 'YMD' | 'DMY' | 'MDY';
  /** IANA zone of the timestamps in the file (broker server time). */
  timeZone: string;
}

export interface ParsedTrade {
  row: number;
  status: 'NEW' | 'DUPLICATE' | 'SKIPPED' | 'ERROR';
  message: string | null;
  ticket: string | null;
  symbol: string | null;
  direction: 'BUY' | 'SELL' | null;
  volume: string | null;
  openAt: string | null;
  openPrice: string | null;
  closeAt: string | null;
  closePrice: string | null;
  commission: string | null;
  swap: string | null;
  profit: string | null;
  /** commission + swap (exact). */
  costs: string | null;
  stopLoss: string | null;
  takeProfit: string | null;
  comment: string | null;
}

export interface TradesAnalysis {
  filename: string;
  fileSha256: string;
  delimiter: string;
  headers: string[];
  sample: string[][];
  mapping: ColumnMapping;
  detected: { decimalSeparator: '.' | ','; dateOrder: 'YMD' | 'DMY' | 'MDY' };
  trades: ParsedTrade[];
  counts: Record<ParsedTrade['status'], number>;
  unknownSymbols: string[];
}

/** "2026.10.08 09:00:05", "08/10/2026 09:00", "2026-10-08T07:00:00Z" … → instant. */
export function parseTimestamp(raw: string, order: TradeImportOptions['dateOrder'], timeZone: string): Date | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const d = new Date(s); // explicit offset in the file wins
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = /^(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (!m) return null;
  const [a, b, c] = [m[1]!, m[2]!, m[3]!];
  const [y, mo, d] = order === 'YMD' || a.length === 4 ? [a, b, c] : order === 'DMY' ? [c, b, a] : [c, a, b];
  const date = `${y.padStart(4, '20')}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  if (!isLocalDate(date)) return null;
  return instantFromZoned(date, { hour: Number(m[4] ?? 0), minute: Number(m[5] ?? 0), second: Number(m[6] ?? 0) }, timeZone);
}

export function detectFormats(table: CsvTable, mapping: ColumnMapping): TradesAnalysis['detected'] {
  const col = (f: TradeField) => (mapping[f] == null ? [] : table.rows.map((r) => r[mapping[f]!] ?? '').filter(Boolean));
  const numbers = [...col('openPrice'), ...col('profit'), ...col('volume')];
  const comma = numbers.filter((x) => /\d,\d{1,2}$|\d,\d{4,}$/.test(x) && !x.includes('.')).length;
  const dot = numbers.filter((x) => /\d\.\d+$/.test(x)).length;
  const dates = col('openTime');
  const firstBig = dates.some((x) => /^(\d{1,2})[./-]/.exec(x) && Number(/^(\d{1,2})/.exec(x)![1]) > 12);
  const secondBig = dates.some((x) => /^\d{1,2}[./-](\d{1,2})/.exec(x) && Number(/^\d{1,2}[./-](\d{1,2})/.exec(x)![1]) > 12);
  return { decimalSeparator: comma > dot ? ',' : '.', dateOrder: dates.some((x) => /^\d{4}/.test(x)) ? 'YMD' : secondBig && !firstBig ? 'MDY' : 'DMY' };
}

const NON_TRADE = /balance|credit|deposit|withdraw|depot|retrait|bonus|transfer|virement|dividend|interest/;

export function interpretRows(table: CsvTable, o: TradeImportOptions): ParsedTrade[] {
  const get = (r: string[], f: TradeField) => (o.mapping[f] == null ? '' : (r[o.mapping[f]!] ?? '').trim());
  const num = (raw: string): Dec | null => parseDecimal(raw, { decimalSeparator: o.decimalSeparator });
  return table.rows.map((r, i) => {
    const base: ParsedTrade = { row: i + 2, status: 'NEW', message: null, ticket: get(r, 'ticket') || null, symbol: null, direction: null, volume: null, openAt: null, openPrice: null, closeAt: null, closePrice: null, commission: null, swap: null, profit: null, costs: null, stopLoss: null, takeProfit: null, comment: get(r, 'comment') || null };
    const type = norm(get(r, 'direction'));
    if (NON_TRADE.test(type)) {
      let amount: string | null = null;
      try {
        amount = num(get(r, 'profit'))?.toFixed() ?? null;
      } catch {
        amount = null; // informative only
      }
      return { ...base, status: 'SKIPPED', message: `"${get(r, 'direction')}" is not a trade. Record deposits, withdrawals and bonuses as transfers/bonus entries so they are never counted as trading results.`, profit: amount };
    }
    if (/limit|stop/.test(type)) return { ...base, status: 'SKIPPED', message: 'Pending order (never executed).' };
    const direction = /^(buy|achat|long|b)\b/.test(type) ? 'BUY' : /^(sell|vente|short|s)\b/.test(type) ? 'SELL' : null;
    try {
      const symbol = get(r, 'symbol').toUpperCase() || null;
      const volume = num(get(r, 'volume'));
      const openPrice = num(get(r, 'openPrice'));
      const openAt = parseTimestamp(get(r, 'openTime'), o.dateOrder, o.timeZone);
      const closeAt = parseTimestamp(get(r, 'closeTime'), o.dateOrder, o.timeZone);
      const closePrice = num(get(r, 'closePrice'));
      const profit = num(get(r, 'profit'));
      const commission = num(get(r, 'commission'));
      const swap = num(get(r, 'swap'));
      const missing = [!symbol && 'symbol', !direction && 'buy/sell', !volume && 'volume', !openAt && 'open time', !openPrice && 'open price'].filter(Boolean);
      const t: ParsedTrade = {
        ...base,
        symbol,
        direction,
        volume: volume?.toFixed() ?? null,
        openAt: openAt?.toISOString() ?? null,
        openPrice: openPrice?.toFixed() ?? null,
        closeAt: closeAt?.toISOString() ?? null,
        closePrice: closePrice?.toFixed() ?? null,
        commission: commission?.toFixed() ?? null,
        swap: swap?.toFixed() ?? null,
        profit: profit?.toFixed() ?? null,
        costs: commission || swap ? (commission ?? dec(0)).plus(swap ?? dec(0)).toFixed() : null,
        stopLoss: num(get(r, 'stopLoss'))?.toFixed() ?? null,
        takeProfit: num(get(r, 'takeProfit'))?.toFixed() ?? null,
      };
      if (missing.length) return { ...t, status: 'ERROR', message: `Missing or unreadable: ${missing.join(', ')}` };
      if (volume && !volume.greaterThan(0)) return { ...t, status: 'ERROR', message: 'Volume must be positive' };
      if (closeAt && (closePrice === null || profit === null)) return { ...t, status: 'ERROR', message: 'Closed trade without close price or profit: the result would be invented.' };
      if (closeAt && openAt && closeAt < openAt) return { ...t, status: 'ERROR', message: 'Closes before it opens (check the date order / columns)' };
      return t;
    } catch (e) {
      return { ...base, status: 'ERROR', message: e instanceof Error ? e.message : 'Unreadable row' };
    }
  });
}

async function markDuplicates(db: DbOrTx, accountId: string, trades: ParsedTrade[]): Promise<void> {
  const existing = await db
    .select({ id: positions.id, ticket: positions.brokerTicket, symbol: instruments.symbol, direction: positions.direction })
    .from(positions)
    .innerJoin(instruments, eq(instruments.id, positions.instrumentId))
    .where(and(eq(positions.accountId, accountId), isNull(positions.deletedAt)));
  const tickets = new Set(existing.map((p) => p.ticket).filter(Boolean));
  const openFills = existing.length
    ? await db.select({ positionId: fills.positionId, at: fills.at, volume: fills.volume, price: fills.price }).from(fills).where(and(inArray(fills.positionId, existing.map((p) => p.id)), eq(fills.side, 'OPEN')))
    : [];
  // Same instrument, side, open instant, volume and price (decimal-normalised: "0.10" = "0.1").
  const fingerprint = (symbol: string, direction: string, at: string, volume: string, price: string) => `${symbol}|${direction}|${at}|${dec(volume).toFixed()}|${dec(price).toFixed()}`;
  const byId = new Map(existing.map((p) => [p.id, p]));
  const prints = new Set(openFills.map((f) => fingerprint(byId.get(f.positionId)!.symbol, byId.get(f.positionId)!.direction, f.at.toISOString(), f.volume, f.price)));
  const seenInFile = new Set<string>();
  for (const t of trades) {
    if (t.status !== 'NEW') continue;
    const key = t.ticket ? `T:${t.ticket}` : `F:${fingerprint(t.symbol!, t.direction!, t.openAt!, t.volume!, t.openPrice!)}`;
    if ((t.ticket && tickets.has(t.ticket)) || (!t.ticket && prints.has(key.slice(2)))) {
      t.status = 'DUPLICATE';
      t.message = 'Already recorded on this account';
    } else if (seenInFile.has(key)) {
      t.status = 'DUPLICATE';
      t.message = 'Appears twice in the file';
    }
    seenInFile.add(key);
  }
}

export async function analyzeTradesCsv(db: DbOrTx, bytes: Uint8Array, filename: string, options: Partial<TradeImportOptions> & { accountId: string; timeZone: string }): Promise<TradesAnalysis> {
  const text = new TextDecoder('utf-8').decode(bytes);
  const table = parseCsv(text);
  if (table.headers.length < 4 || table.rows.length === 0) throw new ServiceError('VALIDATION', 'No table found: the file needs a header row and at least one trade.');
  const mapping = options.mapping ?? suggestMapping(table.headers);
  const detected = detectFormats(table, mapping);
  const o: TradeImportOptions = { accountId: options.accountId, mapping, decimalSeparator: options.decimalSeparator ?? detected.decimalSeparator, dateOrder: options.dateOrder ?? detected.dateOrder, timeZone: options.timeZone };
  const trades = interpretRows(table, o);
  await markDuplicates(db, o.accountId, trades);
  const known = new Set((await db.select({ symbol: instruments.symbol }).from(instruments)).map((x) => x.symbol));
  const counts = { NEW: 0, DUPLICATE: 0, SKIPPED: 0, ERROR: 0 };
  for (const t of trades) counts[t.status]++;
  return {
    filename,
    fileSha256: createHash('sha256').update(bytes).digest('hex'),
    delimiter: table.delimiter,
    headers: table.headers,
    sample: table.rows.slice(0, 5),
    mapping,
    detected,
    trades,
    counts,
    unknownSymbols: [...new Set(trades.filter((t) => t.status === 'NEW' && t.symbol && !known.has(t.symbol)).map((t) => t.symbol!))],
  };
}

/** Create one position per NEW row (open fill + close fill when closed). Nothing else is touched. */
export async function commitTradesCsv(ctx: ServiceContext, bytes: Uint8Array, filename: string, options: TradeImportOptions): Promise<{ batchId: string; created: number; duplicates: number; skipped: number; errors: number; instrumentsCreated: string[] }> {
  const [account] = await ctx.db.select().from(accounts).where(eq(accounts.id, options.accountId));
  if (!account || !account.isTrading) throw new ServiceError('VALIDATION', 'Choose a trading account');
  const a = await analyzeTradesCsv(ctx.db, bytes, filename, options);
  return inTransaction(ctx, async (c) => {
    const [batch] = await c.db
      .insert(importBatches)
      .values({ kind: 'BROKER_TRADES_CSV', filename, fileSha256: a.fileSha256, status: 'COMMITTED', issues: a.trades.filter((t) => t.status === 'ERROR').map((t) => ({ row: t.row, message: t.message })), createdAt: c.now, committedAt: c.now })
      .returning();
    const symbols = new Map((await c.db.select({ id: instruments.id, symbol: instruments.symbol }).from(instruments)).map((x) => [x.symbol, x.id]));
    const instrumentsCreated: string[] = [];
    let created = 0;
    for (const t of a.trades.filter((x) => x.status === 'NEW')) {
      let instrumentId = symbols.get(t.symbol!);
      if (!instrumentId) {
        const [row] = await c.db.insert(instruments).values({ symbol: t.symbol!, assetClass: 'OTHER', quoteCurrency: account.currency, notes: `Created by the import of ${filename}. Check the asset class, quote currency and contract size.`, createdAt: c.now, updatedAt: c.now }).returning();
        instrumentId = row!.id;
        symbols.set(t.symbol!, instrumentId);
        instrumentsCreated.push(t.symbol!);
      }
      await createPosition(
        c,
        {
          accountId: account.id,
          instrumentId,
          direction: t.direction!,
          brokerTicket: t.ticket,
          stopLoss: t.stopLoss,
          takeProfit: t.takeProfit,
          notes: t.comment,
          fills: [
            { side: 'OPEN', at: t.openAt!, volume: t.volume!, price: t.openPrice!, commission: t.commission },
            ...(t.closeAt ? [{ side: 'CLOSE' as const, at: t.closeAt, volume: t.volume!, price: t.closePrice!, pnl: t.profit, swap: t.swap }] : []),
          ],
        },
        { source: 'IMPORT', importBatchId: batch!.id },
      );
      created++;
    }
    const summary = { created, duplicates: a.counts.DUPLICATE, skipped: a.counts.SKIPPED, errors: a.counts.ERROR, instrumentsCreated };
    await c.db.update(importBatches).set({ summary }).where(eq(importBatches.id, batch!.id));
    await audit(c, 'import_batch', batch!.id, 'IMPORT', null, { filename, ...summary });
    return { batchId: batch!.id, ...summary };
  });
}

/** Undo a trade import: the positions it created are deleted (their ledger entries voided, history kept). */
export async function rollbackTradesImport(ctx: ServiceContext, batchId: string): Promise<number> {
  return inTransaction(ctx, async (c) => {
    const list = await c.db.select({ id: positions.id }).from(positions).where(and(eq(positions.importBatchId, batchId), isNull(positions.deletedAt)));
    for (const p of list) await deletePosition(c, p.id);
    return list.length;
  });
}
