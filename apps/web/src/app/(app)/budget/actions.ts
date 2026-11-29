'use server';
import { instantFromZoned } from '@fcc/engine';
import { revalidatePath } from 'next/cache';
import { actionContext } from '@/server/auth/dal';
import { type ActionState, runAction } from '@/server/actions';
import { confirmOccurrence, copyBudgetMonth, createRecurringRule, deleteBudgetLine, saveMonthlyReview, setManualActual, setRecurringRuleActive, skipOccurrence, upsertBudgetLine } from '@/server/services/budget';
import { getSettings } from '@/server/services/reference';

const done = (message: string): ActionState => {
  revalidatePath('/', 'layout');
  return { ok: true, message };
};

export async function upsertBudgetLineAction(input: Record<string, unknown>): Promise<ActionState> {
  return runAction(async () => {
    await upsertBudgetLine(await actionContext(), input);
    return done('Plan updated');
  });
}

export async function deleteBudgetLineAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    await deleteBudgetLine(await actionContext(), id);
    return done('Line removed');
  });
}

export async function copyMonthAction(from: string, to: string): Promise<ActionState> {
  return runAction(async () => {
    const n = await copyBudgetMonth(await actionContext(), from, to);
    return done(`${n} line(s) copied from ${from}`);
  });
}

export async function setManualActualAction(input: Record<string, unknown>): Promise<ActionState> {
  return runAction(async () => {
    await setManualActual(await actionContext(), input);
    return done('Figure saved');
  });
}

export async function saveReviewAction(input: Record<string, unknown>): Promise<ActionState> {
  return runAction(async () => {
    await saveMonthlyReview(await actionContext(), input);
    return done('Review saved');
  });
}

export async function createRecurringAction(input: Record<string, unknown>): Promise<ActionState> {
  return runAction(async () => {
    await createRecurringRule(await actionContext(), input);
    return done('Recurring item added');
  });
}

export async function toggleRecurringAction(id: string, active: boolean): Promise<ActionState> {
  return runAction(async () => {
    await setRecurringRuleActive(await actionContext(), id, active);
    return done(active ? 'Reactivated' : 'Paused');
  });
}

export async function confirmOccurrenceAction(input: { ruleId: string; occurrenceDate: string; amount?: string }): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    const { timeZone } = await getSettings(ctx.db);
    const occurredAt = instantFromZoned(input.occurrenceDate, { hour: 12, minute: 0 }, timeZone).toISOString();
    await confirmOccurrence(ctx, { ...input, occurredAt });
    return done('Recorded as an actual transaction');
  });
}

export async function skipOccurrenceAction(ruleId: string, occurrenceDate: string): Promise<ActionState> {
  return runAction(async () => {
    await skipOccurrence(await actionContext(), ruleId, occurrenceDate);
    return done('Skipped for this month');
  });
}
