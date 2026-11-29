import { type Dec, ZERO, tx as factories } from '@fcc/engine';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../db/client';
import { accounts, fills, instruments, positions, strategies, tags, tradeIdeaTags, tradeIdeas, transactions } from '../db/schema';
import { insertTransaction } from '../ledger/repository';
import { decimalInput, instant, optionalDecimal, optionalText, parseInput } from '../validation';
import { type ServiceContext, ServiceError, audit, inTransaction, notFound } from './context';
import { systemCategories } from './reference';

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

const fillSchema = z.object({
  side: z.enum(['OPEN', 'CLOSE']),
  at: instant,
  volume: decimalInput.refine((d) => d.greaterThan(0), 'Volume must be > 0'),
  price: decimalInput,
  /** CLOSE fills: realised P&L as reported by the broker (gross of commission and swap). */
  pnl: optionalDecimal,
  /** Signed as on the statement (commissions are usually negative). */
  commission: optionalDecimal,
  swap: optionalDecimal,
  brokerDealId: optionalText(80),
});

export const ideaSchema = z.object({
  instrumentId: z.uuid().nullable().optional(),
  direction: z.enum(['BUY', 'SELL']).nullable().optional(),
  bias: z.enum(['LONG', 'SHORT', 'NEUTRAL']).nullable().optional(),
  plannedEntry: optionalDecimal,
  plannedStop: optionalDecimal,
  plannedTarget: optionalDecimal,
  plannedRisk: optionalDecimal,
  signalSource: z.enum(['SIGNAL', 'SELF']).nullable().optional(),
  signalProvider: optionalText(80),
  strategyId: z.uuid().nullable().optional(),
  /** Create the strategy on the fly. */
  strategyName: optionalText(80),
  session: optionalText(40),
  thesis: optionalText(4000),
  review: optionalText(4000),
  followedPlan: z.boolean().nullable().optional(),
  executionRating: z.number().int().min(1).max(5).nullable().optional(),
  emotions: optionalText(400),
  tagIds: z.array(z.uuid()).optional(),
});

export const positionSchema = z.object({
  accountId: z.uuid(),
  instrumentId: z.uuid(),
  direction: z.enum(['BUY', 'SELL']),
  ideaId: z.uuid().nullable().optional(),
  /** Create a new idea for this position with these planning/review fields. */
  idea: ideaSchema.nullable().optional(),
  brokerTicket: optionalText(80),
  stopLoss: optionalDecimal,
  takeProfit: optionalDecimal,
  closeReason: z.enum(['TP', 'SL', 'MANUAL', 'STOP_OUT', 'OTHER']).nullable().optional(),
  notes: optionalText(4000),
  fills: z.array(fillSchema).min(1, 'At least the opening execution is required'),
});
export type PositionInput = z.input<typeof positionSchema>;

type ParsedFill = z.output<typeof fillSchema>;

/** Executions must open before they close, never over-close, and every close carries the broker P&L. */
function validateFills(list: ParsedFill[]): void {
  const opens = list.filter((f) => f.side === 'OPEN');
  if (opens.length === 0) throw new ServiceError('VALIDATION', 'A position needs an opening execution', { fields: { fills: 'Missing opening execution' } });
  const firstOpen = Math.min(...opens.map((f) => f.at.getTime()));
  const opened = opens.reduce((a, f) => a.plus(f.volume), ZERO);
  let closed = ZERO;
  for (const f of list) {
    if (f.side !== 'CLOSE') continue;
    if (f.at.getTime() < firstOpen) throw new ServiceError('VALIDATION', 'A closing execution cannot happen before the position is opened', { fields: { fills: 'Close before open' } });
    if (f.pnl == null) throw new ServiceError('VALIDATION', 'Enter the realised P&L reported by the broker for every close', { fields: { fills: 'Missing P&L' } });
    closed = closed.plus(f.volume);
  }
  if (closed.greaterThan(opened)) throw new ServiceError('VALIDATION', 'Closed volume exceeds opened volume', { fields: { fills: 'Over-closed' } });
}

// ---------------------------------------------------------------------------
// Ideas
// ---------------------------------------------------------------------------

async function resolveStrategy(ctx: ServiceContext, id: string | null | undefined, name: string | null | undefined): Promise<string | null> {
  if (id) return id;
  if (!name) return null;
  const existing = await ctx.db.select().from(strategies).where(sql`lower(${strategies.name}) = lower(${name})`);
  if (existing[0]) return existing[0].id;
  const [row] = await ctx.db.insert(strategies).values({ name, createdAt: ctx.now }).returning();
  return row!.id;
}

const str = (d: Dec | null | undefined) => (d === null || d === undefined ? null : d.toFixed());

async function writeIdea(ctx: ServiceContext, input: z.output<typeof ideaSchema>, accountId: string | null, existingId?: string): Promise<string> {
  const values = {
    accountId,
    instrumentId: input.instrumentId ?? null,
    direction: input.direction ?? null,
    bias: input.bias ?? null,
    plannedEntry: str(input.plannedEntry),
    plannedStop: str(input.plannedStop),
    plannedTarget: str(input.plannedTarget),
    plannedRisk: str(input.plannedRisk),
    signalSource: input.signalSource ?? null,
    signalProvider: input.signalProvider ?? null,
    strategyId: await resolveStrategy(ctx, input.strategyId, input.strategyName),
    session: input.session ?? null,
    thesis: input.thesis ?? null,
    review: input.review ?? null,
    followedPlan: input.followedPlan ?? null,
    executionRating: input.executionRating ?? null,
    emotions: input.emotions ?? null,
    updatedAt: ctx.now,
  };
  let id = existingId;
  if (id) {
    await ctx.db.update(tradeIdeas).set(values).where(eq(tradeIdeas.id, id));
  } else {
    const [row] = await ctx.db.insert(tradeIdeas).values({ ...values, createdAt: ctx.now }).returning({ id: tradeIdeas.id });
    id = row!.id;
  }
  if (input.tagIds) {
    await ctx.db.delete(tradeIdeaTags).where(eq(tradeIdeaTags.ideaId, id));
    if (input.tagIds.length) await ctx.db.insert(tradeIdeaTags).values(input.tagIds.map((tagId) => ({ ideaId: id!, tagId })));
  }
  return id;
}

export async function updateIdea(ctx: ServiceContext, id: string, raw: unknown): Promise<void> {
  const input = parseInput(ideaSchema, raw);
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(tradeIdeas).where(eq(tradeIdeas.id, id));
    if (!before || before.deletedAt) throw notFound('Trade idea');
    await writeIdea(c, input, before.accountId, id);
    await audit(c, 'trade_idea', id, 'UPDATE', before, input);
  });
}

// ---------------------------------------------------------------------------
// Positions & fills (+ generated ledger entries)
// ---------------------------------------------------------------------------

/** Post one ledger entry per fill with a financial effect (P&L, commission, swap). */
async function postFillEntries(ctx: ServiceContext, positionId: string, accountId: string, currency: string, label: string): Promise<void> {
  const cats = await systemCategories(ctx.db);
  const rows = await ctx.db.select().from(fills).where(eq(fills.positionId, positionId)).orderBy(asc(fills.at));
  for (const f of rows) {
    const t = factories.tradeResult({
      id: crypto.randomUUID(),
      occurredAt: f.at,
      accountId,
      currency,
      grossPnl: f.side === 'CLOSE' && f.pnl !== null ? decimalInput.parse(f.pnl) : decimalInput.parse('0'),
      commission: f.commission === null ? undefined : decimalInput.parse(f.commission),
      swap: f.swap === null ? undefined : decimalInput.parse(f.swap),
      pnlCategoryId: cats.TRADING_PNL,
      commissionCategoryId: cats.TRADING_COMMISSION,
      swapCategoryId: cats.TRADING_SWAP,
      description: `${label} — ${f.side === 'OPEN' ? 'open' : 'close'}`,
    });
    if (t) await insertTransaction(ctx, t, { source: 'SYSTEM', fillId: f.id, description: t.description ?? null });
  }
}

/** Soft-delete the ledger entries generated from this position's fills. */
async function voidFillEntries(ctx: ServiceContext, positionId: string): Promise<void> {
  const fillIds = (await ctx.db.select({ id: fills.id }).from(fills).where(eq(fills.positionId, positionId))).map((f) => f.id);
  if (fillIds.length === 0) return;
  await ctx.db
    .update(transactions)
    .set({ deletedAt: ctx.now, updatedAt: ctx.now })
    .where(and(inArray(transactions.fillId, fillIds), isNull(transactions.deletedAt)));
}

async function loadAccountAndInstrument(ctx: ServiceContext, accountId: string, instrumentId: string) {
  const [account] = await ctx.db.select().from(accounts).where(eq(accounts.id, accountId));
  if (!account) throw notFound('Account');
  if (account.archivedAt) throw new ServiceError('ACCOUNT_ARCHIVED', `Account "${account.name}" is archived`);
  if (!account.isTrading) throw new ServiceError('NOT_TRADING_ACCOUNT', `"${account.name}" is not a trading account (enable it in the account settings)`);
  const [instrument] = await ctx.db.select().from(instruments).where(eq(instruments.id, instrumentId));
  if (!instrument) throw notFound('Instrument');
  return { account, instrument };
}

export async function createPosition(ctx: ServiceContext, raw: PositionInput, meta: { source?: 'MANUAL' | 'IMPORT'; importBatchId?: string | null } = {}): Promise<string> {
  const input = parseInput(positionSchema, raw);
  validateFills(input.fills);
  return inTransaction(ctx, async (c) => {
    const { account, instrument } = await loadAccountAndInstrument(c, input.accountId, input.instrumentId);
    let ideaId = input.ideaId ?? null;
    if (!ideaId && input.idea) ideaId = await writeIdea(c, { ...input.idea, instrumentId: input.idea.instrumentId ?? input.instrumentId, direction: input.idea.direction ?? input.direction }, account.id);
    if (ideaId) {
      const [idea] = await c.db.select().from(tradeIdeas).where(eq(tradeIdeas.id, ideaId));
      if (!idea || idea.deletedAt) throw notFound('Trade idea');
    }
    const [pos] = await c.db
      .insert(positions)
      .values({
        ideaId,
        accountId: account.id,
        instrumentId: instrument.id,
        direction: input.direction,
        brokerTicket: input.brokerTicket ?? null,
        stopLoss: str(input.stopLoss),
        takeProfit: str(input.takeProfit),
        closeReason: input.closeReason ?? null,
        notes: input.notes ?? null,
        source: meta.source ?? 'MANUAL',
        importBatchId: meta.importBatchId ?? null,
        createdAt: c.now,
        updatedAt: c.now,
      })
      .returning();
    await c.db.insert(fills).values(
      input.fills.map((f) => ({
        positionId: pos!.id,
        side: f.side,
        at: f.at,
        volume: f.volume.toFixed(),
        price: f.price.toFixed(),
        pnl: str(f.pnl),
        commission: str(f.commission),
        swap: str(f.swap),
        brokerDealId: f.brokerDealId ?? null,
        createdAt: c.now,
      })),
    );
    await postFillEntries(c, pos!.id, account.id, account.currency, `${instrument.symbol} ${input.direction}`);
    await audit(c, 'position', pos!.id, 'CREATE', null, { ...input, fills: input.fills });
    return pos!.id;
  });
}

/** Replace a position's details and executions; generated ledger entries are re-posted. */
export async function updatePosition(ctx: ServiceContext, id: string, raw: PositionInput): Promise<void> {
  const input = parseInput(positionSchema, raw);
  validateFills(input.fills);
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(positions).where(eq(positions.id, id));
    if (!before || before.deletedAt) throw notFound('Position');
    const beforeFills = await c.db.select().from(fills).where(eq(fills.positionId, id));
    const { account, instrument } = await loadAccountAndInstrument(c, input.accountId, input.instrumentId);
    let ideaId = input.ideaId === undefined ? before.ideaId : input.ideaId;
    if (input.idea) ideaId = await writeIdea(c, { ...input.idea, instrumentId: input.idea.instrumentId ?? input.instrumentId, direction: input.idea.direction ?? input.direction }, account.id, ideaId ?? undefined);
    await voidFillEntries(c, id);
    await c.db.delete(fills).where(eq(fills.positionId, id));
    await c.db
      .update(positions)
      .set({
        ideaId,
        accountId: account.id,
        instrumentId: instrument.id,
        direction: input.direction,
        brokerTicket: input.brokerTicket ?? null,
        stopLoss: str(input.stopLoss),
        takeProfit: str(input.takeProfit),
        closeReason: input.closeReason ?? null,
        notes: input.notes ?? null,
        updatedAt: c.now,
      })
      .where(eq(positions.id, id));
    await c.db.insert(fills).values(
      input.fills.map((f) => ({
        positionId: id,
        side: f.side,
        at: f.at,
        volume: f.volume.toFixed(),
        price: f.price.toFixed(),
        pnl: str(f.pnl),
        commission: str(f.commission),
        swap: str(f.swap),
        brokerDealId: f.brokerDealId ?? null,
        createdAt: c.now,
      })),
    );
    await postFillEntries(c, id, account.id, account.currency, `${instrument.symbol} ${input.direction}`);
    await audit(c, 'position', id, 'UPDATE', { ...before, fills: beforeFills }, input);
  });
}

export async function deletePosition(ctx: ServiceContext, id: string): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(positions).where(eq(positions.id, id));
    if (!before || before.deletedAt) throw notFound('Position');
    await voidFillEntries(c, id);
    await c.db.update(positions).set({ deletedAt: c.now, updatedAt: c.now }).where(eq(positions.id, id));
    await audit(c, 'position', id, 'DELETE', before, null);
  });
}

// ---------------------------------------------------------------------------
// Instruments
// ---------------------------------------------------------------------------

const instrumentSchema = z.object({
  symbol: z.string().trim().min(1).max(30).transform((s) => s.toUpperCase()),
  name: optionalText(80),
  assetClass: z.enum(['FX', 'METAL', 'INDEX', 'CRYPTO', 'ENERGY', 'STOCK', 'OTHER']).default('OTHER'),
  quoteCurrency: z.string().trim().regex(/^[A-Z0-9]{2,10}$/),
  contractSize: optionalDecimal,
});

export async function createInstrument(ctx: ServiceContext, raw: unknown): Promise<string> {
  const input = parseInput(instrumentSchema, raw);
  return inTransaction(ctx, async (c) => {
    const existing = await c.db.select().from(instruments).where(eq(instruments.symbol, input.symbol));
    if (existing[0]) return existing[0].id;
    const [row] = await c.db
      .insert(instruments)
      .values({ symbol: input.symbol, name: input.name ?? null, assetClass: input.assetClass, quoteCurrency: input.quoteCurrency, contractSize: str(input.contractSize), createdAt: c.now, updatedAt: c.now })
      .returning();
    await audit(c, 'instrument', row!.id, 'CREATE', null, row);
    return row!.id;
  });
}

export async function listInstruments(db: DbOrTx) {
  return db.select().from(instruments).orderBy(asc(instruments.symbol));
}

export async function listStrategies(db: DbOrTx) {
  return db.select().from(strategies).where(isNull(strategies.archivedAt)).orderBy(asc(strategies.name));
}

export async function listActiveTags(db: DbOrTx) {
  return db.select().from(tags).where(eq(tags.isActive, true)).orderBy(asc(tags.sortOrder), asc(tags.name));
}
