import { tx as f } from '@fcc/engine';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../db/client';
import { ASSET_CLASSES, accounts, assets, prices } from '../db/schema';
import { type TransactionMeta, insertTransaction } from '../ledger/repository';
import { decimalInput, instant, localDate, nonNegativeDecimal, optionalDecimal, optionalText, parseInput, positiveDecimal } from '../validation';
import { type ServiceContext, ServiceError, audit, inTransaction, notFound } from './context';
import { systemCategories } from './reference';

// ---------------------------------------------------------------------------
// Assets & prices
// ---------------------------------------------------------------------------

const assetSchema = z.object({
  symbol: z.string().trim().min(1).max(30).transform((s) => s.toUpperCase()),
  name: z.string().trim().min(1).max(120),
  assetClass: z.enum(ASSET_CLASSES),
  currency: z.string().trim().regex(/^[A-Z0-9]{2,10}$/),
  isin: optionalText(20),
  coingeckoId: optionalText(80),
  notes: optionalText(),
});

export async function createAsset(ctx: ServiceContext, raw: unknown): Promise<string> {
  const input = parseInput(assetSchema, raw);
  return inTransaction(ctx, async (c) => {
    const existing = await c.db.select().from(assets).where(and(eq(assets.symbol, input.symbol), eq(assets.currency, input.currency)));
    if (existing[0]) throw new ServiceError('DUPLICATE', `${input.symbol} (${input.currency}) already exists`, { fields: { symbol: 'Already exists' } });
    const [row] = await c.db
      .insert(assets)
      .values({ ...input, isin: input.isin ?? null, coingeckoId: input.coingeckoId ?? null, notes: input.notes ?? null, priceSource: input.coingeckoId ? 'COINGECKO' : 'MANUAL', createdAt: c.now, updatedAt: c.now })
      .returning();
    await audit(c, 'asset', row!.id, 'CREATE', null, row);
    return row!.id;
  });
}

export async function listAssets(db: DbOrTx) {
  return db.select().from(assets).where(isNull(assets.archivedAt)).orderBy(asc(assets.symbol));
}

const priceSchema = z.object({ assetId: z.uuid(), date: localDate, price: nonNegativeDecimal, source: z.string().default('MANUAL') });

/** Upsert a price (one per asset, date and source). */
export async function setPrice(ctx: ServiceContext, raw: unknown): Promise<void> {
  const input = parseInput(priceSchema, raw);
  await inTransaction(ctx, async (c) => {
    const [asset] = await c.db.select().from(assets).where(eq(assets.id, input.assetId));
    if (!asset) throw notFound('Asset');
    await c.db
      .insert(prices)
      .values({ assetId: asset.id, date: input.date, price: input.price.toFixed(), currency: asset.currency, source: input.source, createdAt: c.now })
      .onConflictDoUpdate({ target: [prices.assetId, prices.date, prices.source], set: { price: input.price.toFixed() } });
    await audit(c, 'price', `${asset.id}:${input.date}:${input.source}`, 'UPDATE', null, { price: input.price.toFixed(), currency: asset.currency });
  });
}

// ---------------------------------------------------------------------------
// Investment operations (booked through the engine factories)
// ---------------------------------------------------------------------------

const common = { occurredAt: instant, description: optionalText(200), notes: optionalText() };
/** Coin the buy/sell is settled in (e.g. USDT for an ETH/USDT trade). Defaults to the account currency. */
const paidInCurrency = z
  .string()
  .trim()
  .regex(/^[A-Z0-9]{2,10}$/)
  .nullish()
  .transform((v) => v ?? undefined);

export const investmentOperationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('BUY'), accountId: z.uuid(), assetId: z.uuid(), quantity: positiveDecimal, price: nonNegativeDecimal, fees: optionalDecimal, paidIn: paidInCurrency, ...common }),
  z.object({ kind: z.literal('SELL'), accountId: z.uuid(), assetId: z.uuid(), quantity: positiveDecimal, price: nonNegativeDecimal, fees: optionalDecimal, paidIn: paidInCurrency, ...common }),
  z.object({
    kind: z.literal('OPENING_POSITION'),
    accountId: z.uuid(),
    assetId: z.uuid(),
    quantity: positiveDecimal,
    /** Value when tracking starts (market value) — the starting capital. */
    openingValue: positiveDecimal,
    /** Historical acquisition cost (PRU × quantity), if you know it. */
    costBasis: optionalDecimal,
    ...common,
  }),
  z.object({ kind: z.literal('TRANSFER_UNITS'), fromAccountId: z.uuid(), toAccountId: z.uuid(), assetId: z.uuid(), quantitySent: positiveDecimal, quantityReceived: optionalDecimal, marketValue: nonNegativeDecimal, ...common }),
  z.object({ kind: z.literal('REWARD'), accountId: z.uuid(), assetId: z.uuid(), quantity: positiveDecimal, fairValue: positiveDecimal, ...common }),
  z.object({ kind: z.literal('SPLIT'), accountId: z.uuid(), assetId: z.uuid(), quantityDelta: decimalInput.refine((d) => !d.isZero(), 'Must not be zero'), ...common }),
]);
export type InvestmentOperationInput = z.input<typeof investmentOperationSchema>;

/** Account types that hold investments (buys/sells of assets are allowed on them). */
export const HOLDING_ACCOUNT_TYPES = ['PEA', 'SECURITIES', 'CRYPTO_EXCHANGE', 'CRYPTO_WALLET', 'STOCK_BROKER', 'EMPLOYEE_SAVINGS', 'RETIREMENT'] as const;

async function holdingAccount(ctx: ServiceContext, id: string) {
  const [a] = await ctx.db.select().from(accounts).where(eq(accounts.id, id));
  if (!a) throw notFound('Account');
  if (a.archivedAt) throw new ServiceError('ACCOUNT_ARCHIVED', `Account "${a.name}" is archived`);
  if (a.valuationMode === 'LEDGER' && !(HOLDING_ACCOUNT_TYPES as readonly string[]).includes(a.type)) {
    throw new ServiceError('NOT_AN_INVESTMENT_ACCOUNT', `"${a.name}" does not hold investments (change its valuation to "Holdings × prices")`);
  }
  return a;
}

async function assetOf(ctx: ServiceContext, id: string) {
  const [a] = await ctx.db.select().from(assets).where(eq(assets.id, id));
  if (!a) throw notFound('Asset');
  return a;
}

/** `meta` lets importers tag the entry (batch, dedupe key, broker order reference). */
export async function recordInvestmentOperation(ctx: ServiceContext, raw: InvestmentOperationInput, meta: TransactionMeta = {}): Promise<string> {
  const op = parseInput(investmentOperationSchema, raw);
  return inTransaction(ctx, async (c) => {
    const id = crypto.randomUUID();
    const base = { id, occurredAt: op.occurredAt, description: op.description ?? null };
    let t;
    switch (op.kind) {
      case 'BUY':
      case 'SELL': {
        const account = await holdingAccount(c, op.accountId);
        const asset = await assetOf(c, op.assetId);
        const params = { ...base, accountId: account.id, assetId: asset.id, quantity: op.quantity, price: op.price, ...(op.fees ? { fees: op.fees } : {}), currency: op.paidIn ?? account.currency };
        t = op.kind === 'BUY' ? f.buy(params) : f.sell(params);
        break;
      }
      case 'OPENING_POSITION': {
        const account = await holdingAccount(c, op.accountId);
        const asset = await assetOf(c, op.assetId);
        const cats = await systemCategories(c.db);
        t = f.openingPosition({ ...base, accountId: account.id, assetId: asset.id, quantity: op.quantity, currency: account.currency, openingValue: op.openingValue, costBasis: op.costBasis ?? null, openingCategoryId: cats.OPENING });
        break;
      }
      case 'TRANSFER_UNITS': {
        const from = await holdingAccount(c, op.fromAccountId);
        await holdingAccount(c, op.toAccountId);
        await assetOf(c, op.assetId);
        t = f.assetTransfer({ ...base, fromAccountId: from.id, toAccountId: op.toAccountId, assetId: op.assetId, quantitySent: op.quantitySent, ...(op.quantityReceived ? { quantityReceived: op.quantityReceived } : {}), marketValue: op.marketValue, currency: from.currency });
        break;
      }
      case 'REWARD': {
        const account = await holdingAccount(c, op.accountId);
        await assetOf(c, op.assetId);
        const cats = await systemCategories(c.db);
        t = f.reward({ ...base, accountId: account.id, assetId: op.assetId, quantity: op.quantity, fairValue: op.fairValue, currency: account.currency, categoryId: cats.REWARDS });
        break;
      }
      case 'SPLIT': {
        const account = await holdingAccount(c, op.accountId);
        await assetOf(c, op.assetId);
        t = f.split({ ...base, accountId: account.id, assetId: op.assetId, quantityDelta: op.quantityDelta, currency: account.currency });
        break;
      }
    }
    await insertTransaction(c, t, { source: 'MANUAL', ...meta, notes: op.notes ?? null, description: op.description ?? null });
    return id;
  });
}

/** Latest stored price date per asset (for the "update prices" screen). */
export async function latestPrices(db: DbOrTx) {
  return db
    .select({ assetId: prices.assetId, date: sql<string>`max(${prices.date})` })
    .from(prices)
    .groupBy(prices.assetId);
}
