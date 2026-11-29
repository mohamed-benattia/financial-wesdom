import { addMonthsToKey, monthRange, validateRule } from '@fcc/engine';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../db/client';
import { accounts, budgetLines, budgetManualActuals, categories, monthlyReviews, recurringRules, recurringSkips } from '../db/schema';
import { decimalInput, localDate, monthKey, nonNegativeDecimal, optionalText, parseInput, positiveDecimal } from '../validation';
import { type ServiceContext, ServiceError, audit, inTransaction, notFound } from './context';
import { recordOperation } from './ledger';

const lineSchema = z.object({
  month: monthKey,
  kind: z.enum(['INCOME', 'EXPENSE', 'SAVINGS', 'TRANSFER_IN']),
  label: z.string().trim().min(1).max(80).optional(),
  categoryId: z.uuid().nullable().optional(),
  accountId: z.uuid().nullable().optional(),
  planned: nonNegativeDecimal,
  notes: optionalText(),
});

/** Create or update the plan line for (month, kind, category|account). */
export async function upsertBudgetLine(ctx: ServiceContext, raw: unknown, meta: { source?: string; importBatchId?: string | null } = {}): Promise<string> {
  const input = parseInput(lineSchema, raw);
  const byCategory = input.kind === 'INCOME' || input.kind === 'EXPENSE';
  if (byCategory && !input.categoryId) throw new ServiceError('VALIDATION', 'Choose a category', { fields: { categoryId: 'Required' } });
  if (!byCategory && !input.accountId) throw new ServiceError('VALIDATION', 'Choose an account', { fields: { accountId: 'Required' } });
  return inTransaction(ctx, async (c) => {
    let label = input.label;
    if (byCategory) {
      const [cat] = await c.db.select().from(categories).where(eq(categories.id, input.categoryId!));
      if (!cat) throw notFound('Category');
      const wanted = input.kind === 'INCOME' ? ['INCOME', 'EMPLOYER_CONTRIBUTION'] : ['EXPENSE', 'TAX'];
      if (!wanted.includes(cat.nature)) throw new ServiceError('CATEGORY_NATURE', `"${cat.name}" cannot be planned as ${input.kind.toLowerCase()}`);
      label ??= cat.name;
    } else {
      const [acc] = await c.db.select().from(accounts).where(eq(accounts.id, input.accountId!));
      if (!acc) throw notFound('Account');
      label ??= acc.name;
    }
    const where = byCategory
      ? and(eq(budgetLines.month, input.month), eq(budgetLines.kind, input.kind), eq(budgetLines.categoryId, input.categoryId!))
      : and(eq(budgetLines.month, input.month), eq(budgetLines.kind, input.kind), eq(budgetLines.accountId, input.accountId!));
    const [existing] = await c.db.select().from(budgetLines).where(where);
    if (existing) {
      await c.db.update(budgetLines).set({ planned: input.planned.toFixed(), label: label!, notes: input.notes ?? existing.notes, updatedAt: c.now }).where(eq(budgetLines.id, existing.id));
      await audit(c, 'budget_line', existing.id, 'UPDATE', { planned: existing.planned }, { planned: input.planned.toFixed() });
      return existing.id;
    }
    const [row] = await c.db
      .insert(budgetLines)
      .values({
        month: input.month,
        kind: input.kind,
        label: label!,
        categoryId: byCategory ? input.categoryId! : null,
        accountId: byCategory ? null : input.accountId!,
        planned: input.planned.toFixed(),
        notes: input.notes ?? null,
        source: meta.source ?? 'MANUAL',
        importBatchId: meta.importBatchId ?? null,
        createdAt: c.now,
        updatedAt: c.now,
      })
      .returning();
    await audit(c, 'budget_line', row!.id, 'CREATE', null, row);
    return row!.id;
  });
}

export async function deleteBudgetLine(ctx: ServiceContext, id: string): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(budgetLines).where(eq(budgetLines.id, id));
    if (!before) throw notFound('Budget line');
    await c.db.delete(budgetLines).where(eq(budgetLines.id, id));
    await audit(c, 'budget_line', id, 'DELETE', before, null);
  });
}

/** Copy every plan line of `from` into `to` (existing lines in `to` are kept). */
export async function copyBudgetMonth(ctx: ServiceContext, from: string, to: string): Promise<number> {
  parseInput(monthKey, from);
  parseInput(monthKey, to);
  return inTransaction(ctx, async (c) => {
    const source = await c.db.select().from(budgetLines).where(eq(budgetLines.month, from));
    let copied = 0;
    for (const l of source) {
      await upsertBudgetLine(c, { month: to, kind: l.kind, label: l.label, categoryId: l.categoryId, accountId: l.accountId, planned: l.planned, notes: l.notes }, { source: 'COPY' });
      copied++;
    }
    return copied;
  });
}

export async function listBudgetLines(db: DbOrTx, month: string) {
  return db.select().from(budgetLines).where(eq(budgetLines.month, month)).orderBy(asc(budgetLines.sortOrder), asc(budgetLines.label));
}

export async function listManualActuals(db: DbOrTx, month: string) {
  return db.select().from(budgetManualActuals).where(eq(budgetManualActuals.month, month));
}

const manualSchema = z.object({
  month: monthKey,
  kind: z.enum(['INCOME', 'EXPENSE', 'SAVINGS', 'TRANSFER_IN']),
  categoryId: z.uuid().nullable().optional(),
  accountId: z.uuid().nullable().optional(),
  amount: decimalInput,
  note: optionalText(500),
});

/** Monthly aggregate for a month without transaction-level data (e.g. from the Excel workbook). */
export async function setManualActual(ctx: ServiceContext, raw: unknown, meta: { source?: string; importBatchId?: string | null; dedupeKey?: string | null } = {}): Promise<void> {
  const input = parseInput(manualSchema, raw);
  await inTransaction(ctx, async (c) => {
    const conds = [eq(budgetManualActuals.month, input.month), eq(budgetManualActuals.kind, input.kind)];
    if (input.categoryId) conds.push(eq(budgetManualActuals.categoryId, input.categoryId));
    if (input.accountId) conds.push(eq(budgetManualActuals.accountId, input.accountId));
    const existing = await c.db.select().from(budgetManualActuals).where(and(...conds));
    if (existing.length) await c.db.delete(budgetManualActuals).where(inArray(budgetManualActuals.id, existing.map((e) => e.id)));
    const [row] = await c.db
      .insert(budgetManualActuals)
      .values({
        month: input.month,
        kind: input.kind,
        categoryId: input.categoryId ?? null,
        accountId: input.accountId ?? null,
        amount: input.amount.toFixed(),
        note: input.note ?? null,
        source: meta.source ?? 'MANUAL',
        importBatchId: meta.importBatchId ?? null,
        dedupeKey: meta.dedupeKey ?? null,
        createdAt: c.now,
      })
      .returning();
    await audit(c, 'manual_actual', row!.id, existing.length ? 'UPDATE' : 'CREATE', existing[0] ?? null, row);
  });
}

const reviewSchema = z.object({
  month: monthKey,
  wentWell: optionalText(4000),
  overBudget: optionalText(4000),
  why: optionalText(4000),
  nextActions: optionalText(4000),
  tradingReview: optionalText(4000),
  mood: z.number().int().min(1).max(5).nullable().optional(),
});

export async function saveMonthlyReview(ctx: ServiceContext, raw: unknown): Promise<void> {
  const input = parseInput(reviewSchema, raw);
  await inTransaction(ctx, async (c) => {
    const values = { wentWell: input.wentWell ?? null, overBudget: input.overBudget ?? null, why: input.why ?? null, nextActions: input.nextActions ?? null, tradingReview: input.tradingReview ?? null, mood: input.mood ?? null, updatedAt: c.now };
    await c.db.insert(monthlyReviews).values({ month: input.month, ...values }).onConflictDoUpdate({ target: monthlyReviews.month, set: values });
    await audit(c, 'monthly_review', input.month, 'UPDATE', null, values);
  });
}

// ---------------------------------------------------------------------------
// Recurring rules
// ---------------------------------------------------------------------------

const ruleSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(['EXPENSE', 'INCOME', 'TRANSFER']),
  amount: positiveDecimal,
  accountId: z.uuid(),
  categoryId: z.uuid().nullable().optional(),
  toAccountId: z.uuid().nullable().optional(),
  frequency: z.enum(['WEEKLY', 'MONTHLY', 'YEARLY']),
  interval: z.number().int().min(1).max(120).default(1),
  dayOfMonth: z.number().int().min(1).max(31).nullable().optional(),
  monthOfYear: z.number().int().min(1).max(12).nullable().optional(),
  weekday: z.number().int().min(1).max(7).nullable().optional(),
  startDate: localDate,
  endDate: localDate.nullable().optional(),
  notes: optionalText(),
});

export async function createRecurringRule(ctx: ServiceContext, raw: unknown): Promise<string> {
  const input = parseInput(ruleSchema, raw);
  if (input.kind === 'TRANSFER' && !input.toAccountId) throw new ServiceError('VALIDATION', 'Choose the destination account', { fields: { toAccountId: 'Required' } });
  if (input.kind !== 'TRANSFER' && !input.categoryId) throw new ServiceError('VALIDATION', 'Choose a category', { fields: { categoryId: 'Required' } });
  return inTransaction(ctx, async (c) => {
    const [acc] = await c.db.select().from(accounts).where(eq(accounts.id, input.accountId));
    if (!acc) throw notFound('Account');
    validateRule({ id: 'new', name: input.name, kind: input.kind, amount: input.amount, currency: acc.currency, accountId: acc.id, frequency: input.frequency, interval: input.interval, dayOfMonth: input.dayOfMonth ?? null, monthOfYear: input.monthOfYear ?? null, weekday: input.weekday ?? null, startDate: input.startDate, endDate: input.endDate ?? null, active: true });
    const [row] = await c.db
      .insert(recurringRules)
      .values({
        name: input.name,
        kind: input.kind,
        amount: input.amount.toFixed(),
        currency: acc.currency,
        accountId: acc.id,
        categoryId: input.categoryId ?? null,
        toAccountId: input.toAccountId ?? null,
        frequency: input.frequency,
        interval: input.interval,
        dayOfMonth: input.dayOfMonth ?? null,
        monthOfYear: input.monthOfYear ?? null,
        weekday: input.weekday ?? null,
        startDate: input.startDate,
        endDate: input.endDate ?? null,
        notes: input.notes ?? null,
        createdAt: c.now,
        updatedAt: c.now,
      })
      .returning();
    await audit(c, 'recurring_rule', row!.id, 'CREATE', null, row);
    return row!.id;
  });
}

export async function setRecurringRuleActive(ctx: ServiceContext, id: string, active: boolean): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(recurringRules).where(eq(recurringRules.id, id));
    if (!before) throw notFound('Recurring item');
    await c.db.update(recurringRules).set({ active, updatedAt: c.now }).where(eq(recurringRules.id, id));
    await audit(c, 'recurring_rule', id, 'UPDATE', { active: before.active }, { active });
  });
}

/**
 * Confirm an occurrence: books a REAL transaction linked to (rule, date). Unique per
 * occurrence, so confirming twice is impossible. The amount can differ from the rule's.
 */
export async function confirmOccurrence(ctx: ServiceContext, input: { ruleId: string; occurrenceDate: string; amount?: string; occurredAt: string }): Promise<string> {
  return inTransaction(ctx, async (c) => {
    const [rule] = await c.db.select().from(recurringRules).where(eq(recurringRules.id, input.ruleId));
    if (!rule) throw notFound('Recurring item');
    const amount = input.amount ?? rule.amount;
    const op =
      rule.kind === 'TRANSFER'
        ? { kind: 'TRANSFER' as const, fromAccountId: rule.accountId, toAccountId: rule.toAccountId!, amount, occurredAt: input.occurredAt, description: rule.name }
        : { kind: rule.kind as 'EXPENSE' | 'INCOME', accountId: rule.accountId, categoryId: rule.categoryId!, amount, occurredAt: input.occurredAt, description: rule.name };
    try {
      return await recordOperation(c, op, { source: 'RECURRING', recurringRuleId: rule.id, occurrenceDate: input.occurrenceDate });
    } catch (e) {
      if (/transactions_occurrence_uq|duplicate key/i.test(String((e as Error)?.message) + String((e as { cause?: Error })?.cause?.message))) {
        throw new ServiceError('ALREADY_CONFIRMED', 'This occurrence is already recorded');
      }
      throw e;
    }
  });
}

export async function skipOccurrence(ctx: ServiceContext, ruleId: string, occurrenceDate: string): Promise<void> {
  await inTransaction(ctx, async (c) => {
    await c.db.insert(recurringSkips).values({ ruleId, occurrenceDate, createdAt: c.now }).onConflictDoNothing();
    await audit(c, 'recurring_rule', ruleId, 'UPDATE', null, { skipped: occurrenceDate });
  });
}

export async function listRecurringRules(db: DbOrTx) {
  return db.select().from(recurringRules).orderBy(asc(recurringRules.name));
}

/** Months of the workbook period for navigation. */
export function monthsAround(month: string, before = 6, after = 6): string[] {
  return monthRange(addMonthsToKey(month, -before), addMonthsToKey(month, after));
}
