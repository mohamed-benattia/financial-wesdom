import { DEFAULT_REPORTING_CLASS, DEFAULT_VALUATION_MODE, type AccountInfo, tx as factories } from '@fcc/engine';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../db/client';
import { ACCOUNT_TYPES, COST_METHODS, REPORTING_CLASSES, VALUATION_MODES, accounts, institutions, transactionLines } from '../db/schema';
import { insertTransaction } from '../ledger/repository';
import { currency, decimalInput, instant, localDate, optionalText, parseInput } from '../validation';
import { type ServiceContext, ServiceError, audit, inTransaction, notFound } from './context';
import { systemCategories } from './reference';

export const accountCreateSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  institutionId: z.uuid().nullable().optional(),
  /** Create the institution on the fly (e.g. a new broker). */
  institutionName: z.string().trim().max(80).optional(),
  type: z.enum(ACCOUNT_TYPES),
  currency,
  reportingClass: z.enum(REPORTING_CLASSES).optional(),
  valuationMode: z.enum(VALUATION_MODES).optional(),
  costMethod: z.enum(COST_METHODS).optional(),
  includeInNetWorth: z.boolean().optional(),
  isTrading: z.boolean().optional(),
  hasCredit: z.boolean().optional(),
  purpose: optionalText(120),
  accountNumberMasked: optionalText(40),
  openedOn: localDate.nullable().optional(),
  notes: optionalText(),
  color: optionalText(20),
  /** Starting balance when tracking begins (booked as an OPENING transaction, never as income). */
  opening: z
    .object({ amount: decimalInput, at: instant })
    .nullable()
    .optional(),
});
export type AccountCreateInput = z.input<typeof accountCreateSchema>;

export const accountUpdateSchema = accountCreateSchema
  .omit({ opening: true, type: true, currency: true })
  .partial()
  .extend({ currency: currency.optional() });

export type AccountRow = typeof accounts.$inferSelect;

export function toAccountInfo(a: AccountRow): AccountInfo {
  return {
    id: a.id,
    name: a.name,
    type: a.type,
    currency: a.currency,
    reportingClass: a.reportingClass,
    valuationMode: a.valuationMode,
    includeInNetWorth: a.includeInNetWorth,
    costMethod: a.costMethod,
    isTrading: a.isTrading,
    institutionId: a.institutionId,
    archivedAt: a.archivedAt,
  };
}

async function resolveInstitution(ctx: ServiceContext, id: string | null | undefined, name: string | undefined): Promise<string | null> {
  if (id) return id;
  if (!name) return null;
  const existing = await ctx.db.select().from(institutions).where(sql`lower(${institutions.name}) = lower(${name})`);
  if (existing[0]) return existing[0].id;
  const [created] = await ctx.db.insert(institutions).values({ name, createdAt: ctx.now, updatedAt: ctx.now }).returning();
  await audit(ctx, 'institution', created!.id, 'CREATE', null, created);
  return created!.id;
}

export async function createAccount(ctx: ServiceContext, raw: AccountCreateInput): Promise<AccountRow> {
  const input = parseInput(accountCreateSchema, raw);
  return inTransaction(ctx, async (c) => {
    const duplicate = await c.db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(sql`lower(${accounts.name}) = lower(${input.name})`, isNull(accounts.archivedAt)));
    if (duplicate.length) throw new ServiceError('DUPLICATE', 'An active account with this name already exists', { fields: { name: 'Already used' } });

    const isTrading = input.isTrading ?? input.type === 'CFD_BROKER';
    const [row] = await c.db
      .insert(accounts)
      .values({
        name: input.name,
        institutionId: await resolveInstitution(c, input.institutionId, input.institutionName),
        type: input.type,
        currency: input.currency,
        reportingClass: input.reportingClass ?? DEFAULT_REPORTING_CLASS[input.type],
        valuationMode: input.valuationMode ?? DEFAULT_VALUATION_MODE[input.type],
        costMethod: input.costMethod ?? 'AVERAGE_COST',
        includeInNetWorth: input.includeInNetWorth ?? true,
        isTrading,
        hasCredit: input.hasCredit ?? isTrading,
        purpose: input.purpose ?? null,
        accountNumberMasked: input.accountNumberMasked ?? null,
        openedOn: input.openedOn ?? null,
        notes: input.notes ?? null,
        color: input.color ?? null,
        createdAt: c.now,
        updatedAt: c.now,
      })
      .returning();
    await audit(c, 'account', row!.id, 'CREATE', null, row);

    if (input.opening && !input.opening.amount.isZero()) {
      const cats = await systemCategories(c.db);
      await insertTransaction(
        c,
        factories.openingBalance({
          id: crypto.randomUUID(),
          occurredAt: input.opening.at,
          accountId: row!.id,
          currency: row!.currency,
          amount: input.opening.amount,
          openingCategoryId: cats.OPENING,
          description: `Opening balance — ${row!.name}`,
        }),
        { source: 'MANUAL' },
      );
    }
    return row!;
  });
}

export async function updateAccount(ctx: ServiceContext, id: string, raw: unknown): Promise<AccountRow> {
  const input = parseInput(accountUpdateSchema, raw);
  return inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(accounts).where(eq(accounts.id, id));
    if (!before) throw notFound('Account');
    if (input.currency && input.currency !== before.currency) {
      const used = await c.db.select({ n: sql<number>`count(*)::int` }).from(transactionLines).where(eq(transactionLines.accountId, id));
      if ((used[0]?.n ?? 0) > 0) throw new ServiceError('CURRENCY_LOCKED', 'The currency of an account with transactions cannot change');
    }
    const { institutionName, ...rest } = input;
    const institutionId = rest.institutionId !== undefined || institutionName ? await resolveInstitution(c, rest.institutionId, institutionName) : before.institutionId;
    const [after] = await c.db
      .update(accounts)
      .set({ ...rest, institutionId, updatedAt: c.now })
      .where(eq(accounts.id, id))
      .returning();
    await audit(c, 'account', id, 'UPDATE', before, after);
    return after!;
  });
}

/** Archive (hide) an account. History stays intact; nothing is deleted. */
export async function archiveAccount(ctx: ServiceContext, id: string, archived = true): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(accounts).where(eq(accounts.id, id));
    if (!before) throw notFound('Account');
    await c.db.update(accounts).set({ archivedAt: archived ? c.now : null, updatedAt: c.now }).where(eq(accounts.id, id));
    await audit(c, 'account', id, archived ? 'ARCHIVE' : 'RESTORE', { archivedAt: before.archivedAt }, { archivedAt: archived ? c.now : null });
  });
}

export async function listAccounts(db: DbOrTx, options: { includeArchived?: boolean } = {}): Promise<AccountRow[]> {
  return db
    .select()
    .from(accounts)
    .where(options.includeArchived ? sql`true` : isNull(accounts.archivedAt))
    .orderBy(asc(accounts.sortOrder), asc(accounts.name));
}

export async function getAccount(db: DbOrTx, id: string): Promise<AccountRow> {
  const [row] = await db.select().from(accounts).where(eq(accounts.id, id));
  if (!row) throw notFound('Account');
  return row;
}

export async function listInstitutions(db: DbOrTx) {
  return db.select().from(institutions).where(isNull(institutions.archivedAt)).orderBy(asc(institutions.name));
}
