import { createHash } from 'node:crypto';
import { DEFAULT_PEGS, type Dec, FxTable, dec, localDateOf, parseDecimal } from '@fcc/engine';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { accounts, assets, fxRates, importBatches, transactions } from '../db/schema';
import { ensureEcbRates } from '../market-data/ecb';
import { softDeleteTransaction } from '../ledger/repository';
import { type ServiceContext, ServiceError, audit, inTransaction } from '../services/context';
import { HOLDING_ACCOUNT_TYPES, createAsset, recordInvestmentOperation } from '../services/investments';
import { getSettings } from '../services/reference';
import { type CsvTable, detectFormats, norm, parseCsv, parseTimestamp } from './trades-csv';

/**
 * Spot / holdings history (exchange or broker accounts that hold assets, e.g. BingX spot).
 * Each row is one independent buy or sell: nothing is paired here. The investments ledger
 * matches sells against earlier buys (FIFO / average cost) and derives the realised P&L.
 */

export const HOLDINGS_BATCH_KIND = 'BROKER_HOLDINGS_CSV';

export const HOLDING_FIELDS = ['orderNo', 'time', 'pair', 'side', 'price', 'amount', 'orderValue', 'fee', 'feeCoin'] as const;
export type HoldingField = (typeof HOLDING_FIELDS)[number];
export type HoldingsMapping = Partial<Record<HoldingField, number | null>>;

const SYNONYMS: Record<HoldingField, string[]> = {
  orderNo: ['order no', 'order number', 'order id', 'order num', 'trade id', 'deal id', 'transaction id', 'ticket', 'id'],
  time: ['time', 'date', 'filled time', 'transaction time', 'date time', 'execution time', 'heure', 'date execution'],
  pair: ['pair', 'symbol', 'market', 'instrument', 'asset', 'symbole', 'actif'],
  side: ['type', 'side', 'direction', 'action', 'buy sell', 'sens'],
  price: ['price', 'avg price', 'fill price', 'execution price', 'prix'],
  amount: ['amount', 'quantity', 'qty', 'filled', 'executed', 'size', 'volume', 'quantite'],
  orderValue: ['order value', 'value', 'total', 'turnover', 'quote amount', 'valeur'],
  fee: ['fee', 'fees', 'commission', 'commissions', 'frais'],
  feeCoin: ['fee coin', 'fee currency', 'fee asset', 'fee token', 'commission coin', 'devise frais'],
};

/** Exact header names first, then "name …" (e.g. "Time(Asia/Shanghai)" → time). */
export function suggestHoldingsMapping(headers: string[]): HoldingsMapping {
  const h = headers.map(norm);
  const used = new Set<number>();
  const find = (names: string[]): number | null => {
    for (const prefix of [false, true]) {
      for (const name of names) {
        const i = h.findIndex((x, idx) => !used.has(idx) && (prefix ? x.startsWith(`${name} `) : x === name));
        if (i >= 0) {
          used.add(i);
          return i;
        }
      }
    }
    return null;
  };
  const mapping: HoldingsMapping = {};
  for (const f of HOLDING_FIELDS) mapping[f] = find(SYNONYMS[f]);
  return mapping;
}

export interface HoldingsImportOptions {
  accountId: string;
  mapping: HoldingsMapping;
  decimalSeparator: '.' | ',';
  dateOrder: 'YMD' | 'DMY' | 'MDY';
  /** IANA zone of the timestamps in the file (exchange server time). */
  timeZone: string;
}

export interface ParsedHolding {
  row: number;
  status: 'NEW' | 'DUPLICATE' | 'SKIPPED' | 'ERROR';
  message: string | null;
  orderNo: string | null;
  pair: string | null;
  side: 'BUY' | 'SELL' | null;
  at: string | null;
  amount: string | null;
  price: string | null;
  orderValue: string | null;
  /** Signed as in the file (fees are negative on BingX). */
  fee: string | null;
  feeCoin: string | null;
  base: string | null;
  quote: string | null;
  /** Units that move in the ledger. A buy whose fee is taken in the bought coin: amount − fee. */
  quantity: string | null;
  /** Fee recorded as a cost, in the quote currency (a bought-coin fee is valued at the execution price). */
  feesQuote: string | null;
  dedupeKey: string | null;
  /** Order value (amount × price) in your base currency at that day's rate; null when no rate is stored yet. */
  baseValue: string | null;
}

export interface HoldingsAnalysis {
  filename: string;
  fileSha256: string;
  delimiter: string;
  headers: string[];
  sample: string[][];
  mapping: HoldingsMapping;
  detected: { decimalSeparator: '.' | ','; dateOrder: 'YMD' | 'DMY' | 'MDY' };
  accountType: string;
  /** Your base currency (reports are shown in it). */
  baseCurrency: string;
  trades: ParsedHolding[];
  counts: Record<ParsedHolding['status'], number>;
  /** Assets that will be created, as "ETH/USDT". */
  newAssets: string[];
  /** Buys and sells to import that have no base-currency rate stored yet (fetched on import). */
  fxMissing: number;
}

// Deposits, withdrawals, rewards… are not purchases: they must never be booked as buys.
const NON_TRADE = /deposit|withdraw|transfer|reward|airdrop|bonus|interest|dividend|earn|convert|distribution|rebate/;
const PAIR = /^([A-Z0-9]+)[/_-]([A-Z0-9]+)$/;

/**
 * Each row is booked in its quote coin (ETH/USDT → USDT cash), whatever the account's own currency is.
 * Reports convert to the base currency at the trade date.
 */
export function interpretHoldingRows(table: CsvTable, o: HoldingsImportOptions): ParsedHolding[] {
  const get = (r: string[], f: HoldingField) => (o.mapping[f] == null ? '' : (r[o.mapping[f]!] ?? '').trim());
  const num = (raw: string): Dec | null => parseDecimal(raw, { decimalSeparator: o.decimalSeparator });
  return table.rows.map((r, i) => {
    const rawType = get(r, 'side');
    const base: ParsedHolding = {
      row: i + 2,
      status: 'NEW',
      message: null,
      orderNo: get(r, 'orderNo') || null,
      pair: get(r, 'pair').toUpperCase() || null,
      side: null,
      at: null,
      amount: null,
      price: null,
      orderValue: null,
      fee: null,
      feeCoin: null,
      base: null,
      quote: null,
      quantity: null,
      feesQuote: null,
      dedupeKey: null,
      baseValue: null,
    };
    const type = norm(rawType);
    if (NON_TRADE.test(type)) {
      return { ...base, status: 'SKIPPED', message: `"${rawType}" is not a buy or sell. Record deposits, withdrawals and rewards as transfers or rewards, never as purchases.` };
    }
    const side = /\bsell\b|\bvente\b/.test(type) ? 'SELL' : /\bbuy\b|\bachat\b/.test(type) ? 'BUY' : null;
    if (!side) return { ...base, status: 'ERROR', message: `Unknown type "${rawType}" (expected buy or sell)` };
    try {
      const pairMatch = PAIR.exec(base.pair ?? '');
      if (!pairMatch) return { ...base, side, status: 'ERROR', message: `Pair "${base.pair ?? ''}" must look like ETH/USDT` };
      const baseCoin = pairMatch[1]!;
      const quoteCoin = pairMatch[2]!;
      const at = parseTimestamp(get(r, 'time'), o.dateOrder, o.timeZone);
      const amount = num(get(r, 'amount'));
      const price = num(get(r, 'price'));
      const orderValue = num(get(r, 'orderValue'));
      const fee = num(get(r, 'fee')) ?? dec(0);
      const feeCoin = get(r, 'feeCoin').toUpperCase() || null;
      if (!at || !amount || !price) {
        const missing = [!at && 'time', !amount && 'amount', !price && 'price'].filter(Boolean).join(', ');
        return { ...base, side, status: 'ERROR', message: `Missing or unreadable: ${missing}` };
      }
      if (!amount.greaterThan(0) || !price.greaterThan(0)) return { ...base, side, status: 'ERROR', message: 'Amount and price must be positive' };
      const cost = amount.times(price);
      if (orderValue && orderValue.minus(cost).abs().greaterThan(orderValue.abs().times('0.001'))) {
        return { ...base, side, status: 'ERROR', message: `Order value ${orderValue.toFixed()} is not amount × price (${cost.toFixed()}): check the columns` };
      }

      // Where the fee was taken decides what the ledger records (cash always equals the order value + quote fees).
      let quantity: Dec = amount;
      let feesQuote: Dec = dec(0);
      const feeAbs = fee.abs();
      if (!feeAbs.isZero()) {
        if (feeCoin === baseCoin) {
          if (side === 'SELL') {
            return { ...base, side, status: 'ERROR', message: `A sell fee taken in ${baseCoin} is not supported yet (expected ${quoteCoin})` };
          }
          if (!feeAbs.lessThan(amount)) return { ...base, side, status: 'ERROR', message: 'The fee is not smaller than the amount bought' };
          quantity = amount.minus(feeAbs); // fewer units really arrived in the account
          feesQuote = feeAbs.times(price); // the lost units, valued at the execution price, are the cost of the fee
        } else if (feeCoin === quoteCoin) {
          feesQuote = feeAbs;
        } else {
          return { ...base, side, status: 'ERROR', message: `Fee paid in ${feeCoin ?? 'an unknown coin'}: only fees in ${baseCoin} or ${quoteCoin} can be recorded` };
        }
      }

      const iso = at.toISOString();
      return {
        ...base,
        side,
        status: 'NEW',
        at: iso,
        amount: amount.toFixed(),
        price: price.toFixed(),
        orderValue: orderValue?.toFixed() ?? null,
        fee: fee.toFixed(),
        feeCoin,
        base: baseCoin,
        quote: quoteCoin,
        quantity: quantity.toFixed(),
        feesQuote: feesQuote.toFixed(),
        dedupeKey: `holdings:${o.accountId}:${[base.orderNo ?? '', base.pair, side, iso, amount.toFixed(), price.toFixed()].join('|')}`,
      };
    } catch (e) {
      return { ...base, status: 'ERROR', message: e instanceof Error ? e.message : 'Unreadable row' };
    }
  });
}

/** Rows already booked on this account (by dedupe key) and rows repeated inside the file. */
async function markDuplicates(db: DbOrTx, accountId: string, trades: ParsedHolding[]): Promise<void> {
  const existing = await db
    .select({ key: transactions.dedupeKey })
    .from(transactions)
    .where(and(isNull(transactions.deletedAt), sql`${transactions.dedupeKey} LIKE ${`holdings:${accountId}:%`}`));
  const known = new Set(existing.map((e) => e.key));
  const seen = new Set<string>();
  for (const t of trades) {
    if (t.status !== 'NEW') continue;
    const key = t.dedupeKey ?? '';
    if (known.has(key)) {
      t.status = 'DUPLICATE';
      t.message = 'Already recorded on this account';
    } else if (seen.has(key)) {
      t.status = 'DUPLICATE';
      t.message = 'Appears twice in the file';
    }
    seen.add(key);
  }
}

/** Stored reference rates (ECB, EUR-based) with the stablecoin pegs. */
async function loadFx(db: DbOrTx): Promise<FxTable> {
  const rows = await db.select().from(fxRates);
  return new FxTable(rows.map((r) => ({ date: r.date, base: r.base, quote: r.quote, rate: dec(r.rate) })));
}

export async function analyzeHoldingsCsv(db: DbOrTx, bytes: Uint8Array, filename: string, options: Partial<HoldingsImportOptions> & { accountId: string; timeZone: string }): Promise<HoldingsAnalysis> {
  const [account] = await db.select().from(accounts).where(eq(accounts.id, options.accountId));
  if (!account || account.archivedAt) throw new ServiceError('VALIDATION', 'Choose a holdings account');
  if (!(HOLDING_ACCOUNT_TYPES as readonly string[]).includes(account.type)) {
    throw new ServiceError('VALIDATION', `"${account.name}" does not hold investments (use an exchange, broker, PEA or crypto account)`);
  }
  const table = parseCsv(new TextDecoder('utf-8').decode(bytes));
  if (table.headers.length < 4 || table.rows.length === 0) throw new ServiceError('VALIDATION', 'No table found: the file needs a header row and at least one trade.');
  const mapping = options.mapping ?? suggestHoldingsMapping(table.headers);
  const detected = detectFormats(table, { openTime: mapping.time, openPrice: mapping.price, volume: mapping.amount });
  const o: HoldingsImportOptions = {
    accountId: account.id,
    mapping,
    decimalSeparator: options.decimalSeparator ?? detected.decimalSeparator,
    dateOrder: options.dateOrder ?? detected.dateOrder,
    timeZone: options.timeZone,
  };
  const trades = interpretHoldingRows(table, o);
  await markDuplicates(db, account.id, trades);
  const settings = await getSettings(db);
  const fx = await loadFx(db);
  let fxMissing = 0;
  for (const t of trades) {
    if (!t.quote || !t.at || !t.amount || !t.price) continue;
    const value = fx.convert(dec(t.amount).times(t.price), t.quote, settings.baseCurrency, localDateOf(new Date(t.at), o.timeZone));
    t.baseValue = value.value?.toFixed() ?? null;
    if (t.status === 'NEW' && t.baseValue === null) fxMissing++;
  }
  const counts = { NEW: 0, DUPLICATE: 0, SKIPPED: 0, ERROR: 0 };
  for (const t of trades) counts[t.status]++;
  const known = new Set((await db.select({ symbol: assets.symbol, currency: assets.currency }).from(assets)).map((a) => `${a.symbol}/${a.currency}`));
  const newAssets = [...new Set(trades.filter((t) => t.status === 'NEW').map((t) => `${t.base}/${t.quote}`))].filter((k) => !known.has(k));
  return {
    filename,
    fileSha256: createHash('sha256').update(bytes).digest('hex'),
    delimiter: table.delimiter,
    headers: table.headers,
    sample: table.rows.slice(0, 5),
    mapping,
    detected,
    accountType: account.type,
    baseCurrency: settings.baseCurrency,
    trades,
    counts,
    newAssets,
    fxMissing,
  };
}

/** Record one investment operation per NEW row. Nothing else is touched. */
export async function commitHoldingsCsv(
  ctx: ServiceContext,
  bytes: Uint8Array,
  filename: string,
  options: HoldingsImportOptions,
  deps: { fetcher?: typeof fetch } = {},
): Promise<{ batchId: string; created: number; duplicates: number; skipped: number; errors: number; assetsCreated: string[]; fxFetched: string[]; fxWarning: string | null }> {
  const a = await analyzeHoldingsCsv(ctx.db, bytes, filename, options);

  // Dynamic EUR/USD: fetch the ECB rates that cover these trade dates (network, so outside the transaction).
  // If that fails the import still goes through; reports show the base-currency value as missing, never a guess.
  const fresh = a.trades.filter((t) => t.status === 'NEW' && t.at && t.quote);
  let fxFetched: string[] = [];
  let fxWarning: string | null = null;
  if (fresh.length > 0) {
    const earliest = fresh.map((t) => localDateOf(new Date(t.at!), options.timeZone)).sort()[0]!;
    const currencies = [...new Set([...fresh.map((t) => t.quote!), a.baseCurrency])].map((c) => DEFAULT_PEGS[c] ?? c);
    try {
      ({ fetched: fxFetched } = await ensureEcbRates(ctx.db, { currencies, earliest, today: ctx.now.toISOString().slice(0, 10) }, deps.fetcher));
    } catch (e) {
      fxWarning = `Exchange rates could not be fetched (${e instanceof Error ? e.message : 'unknown error'}): the trades are imported, but their ${a.baseCurrency} values will show as missing until rates are imported.`;
    }
  }

  return inTransaction(ctx, async (c) => {
    const [batch] = await c.db
      .insert(importBatches)
      .values({
        kind: HOLDINGS_BATCH_KIND,
        filename,
        fileSha256: a.fileSha256,
        status: 'COMMITTED',
        issues: a.trades.filter((t) => t.status === 'ERROR').map((t) => ({ row: t.row, message: t.message })),
        createdAt: c.now,
        committedAt: c.now,
      })
      .returning();
    const assetIds = new Map((await c.db.select({ id: assets.id, symbol: assets.symbol, currency: assets.currency }).from(assets)).map((x) => [`${x.symbol}/${x.currency}`, x.id]));
    const assetsCreated: string[] = [];
    const cryptoAccount = a.accountType === 'CRYPTO_EXCHANGE' || a.accountType === 'CRYPTO_WALLET';
    let created = 0;
    for (const t of a.trades.filter((x) => x.status === 'NEW')) {
      const pair = `${t.base}/${t.quote}`;
      let assetId = assetIds.get(pair);
      if (!assetId) {
        assetId = await createAsset(c, {
          symbol: t.base,
          name: t.base,
          assetClass: cryptoAccount ? 'CRYPTO' : 'OTHER',
          currency: t.quote,
          notes: `Created by the import of ${filename}. Check the name, asset class and price source.`,
        });
        assetIds.set(pair, assetId);
        assetsCreated.push(pair);
      }
      await recordInvestmentOperation(
        c,
        {
          kind: t.side!,
          accountId: options.accountId,
          assetId,
          quantity: t.quantity!,
          price: t.price!,
          fees: t.feesQuote,
          paidIn: t.quote,
          occurredAt: t.at!,
          description: `${t.side === 'BUY' ? 'Buy' : 'Sell'} ${t.base} (${t.pair})`,
        },
        { source: 'IMPORT', importBatchId: batch!.id, dedupeKey: t.dedupeKey, externalRef: t.orderNo },
      );
      created++;
    }
    const summary = { created, duplicates: a.counts.DUPLICATE, skipped: a.counts.SKIPPED, errors: a.counts.ERROR, assetsCreated };
    await c.db.update(importBatches).set({ summary }).where(eq(importBatches.id, batch!.id));
    await audit(c, 'import_batch', batch!.id, 'IMPORT', null, { filename, ...summary, fxFetched });
    return { batchId: batch!.id, ...summary, fxFetched, fxWarning };
  });
}

/** Undo a holdings import: its buys and sells are voided (kept in history). Assets created stay. */
export async function rollbackHoldingsImport(ctx: ServiceContext, batchId: string): Promise<number> {
  return inTransaction(ctx, async (c) => {
    const list = await c.db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.importBatchId, batchId), isNull(transactions.deletedAt)));
    for (const t of list) await softDeleteTransaction(c, t.id);
    return list.length;
  });
}
