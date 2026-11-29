import 'server-only';
import { type BudgetResult, type CategoryNature, computeBudget, dec, forecastRecurring, localDateOf, monthEnd, monthStart } from '@fcc/engine';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { categories, monthlyReviews, recurringRules, recurringSkips, transactions } from '../db/schema';
import { listBudgetLines, listManualActuals } from '../services/budget';
import type { ValuedDTO } from './dto';
import { v } from './dto';
import type { PortfolioContext } from './portfolio';

export interface BudgetLineDTO {
  id: string;
  kind: string;
  label: string;
  categoryId: string | null;
  accountId: string | null;
  planned: string;
  actual: ValuedDTO;
  source: string;
  variance: string | null;
  progress: string | null;
  status: string;
  expectedRecurring: string;
}

export interface BudgetViewDTO {
  month: string;
  period: string;
  coverage: string;
  sections: Record<'income' | 'savings' | 'expenses' | 'transfersIn', { lines: BudgetLineDTO[]; planned: string; actual: ValuedDTO }>;
  unplanned: Array<{ categoryId: string; name: string; side: string; actual: string }>;
  investmentIncome: string;
  unallocatedPlan: string;
  remaining: { planned: string; actual: ValuedDTO };
  savingsRate: { planned: string | null; actual: ValuedDTO };
  forecast: Array<{ ruleId: string; name: string; kind: string; date: string; amount: string; currency: string; status: string }>;
  review: { wentWell: string | null; overBudget: string | null; why: string | null; nextActions: string | null; tradingReview: string | null; mood: number | null } | null;
  quality: BudgetResult['quality'];
}

export async function budgetView(db: DbOrTx, pc: PortfolioContext, month: string, now: Date): Promise<BudgetViewDTO> {
  const [lines, manual, catRows, rules, confirmations, skips, reviewRows] = await Promise.all([
    listBudgetLines(db, month),
    listManualActuals(db, month),
    db.select().from(categories),
    db.select().from(recurringRules),
    db
      .select({ ruleId: transactions.recurringRuleId, date: transactions.occurrenceDate, id: transactions.id })
      .from(transactions)
      .where(and(isNotNull(transactions.recurringRuleId), isNull(transactions.deletedAt))),
    db.select().from(recurringSkips),
    db.select().from(monthlyReviews).where(eq(monthlyReviews.month, month)),
  ]);
  const tz = pc.settings.timeZone;
  const today = localDateOf(now, tz);
  const forecast = forecastRecurring(
    rules.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind as 'EXPENSE' | 'INCOME' | 'TRANSFER',
      amount: dec(r.amount),
      currency: r.currency,
      accountId: r.accountId,
      categoryId: r.categoryId,
      toAccountId: r.toAccountId,
      frequency: r.frequency as 'WEEKLY' | 'MONTHLY' | 'YEARLY',
      interval: r.interval,
      dayOfMonth: r.dayOfMonth,
      monthOfYear: r.monthOfYear,
      weekday: r.weekday,
      startDate: r.startDate,
      endDate: r.endDate,
      active: r.active,
    })),
    [
      ...confirmations.map((c) => ({ ruleId: c.ruleId!, occurrenceDate: c.date!, transactionId: c.id })),
      ...skips.map((s) => ({ ruleId: s.ruleId, occurrenceDate: s.occurrenceDate, skipped: true })),
    ],
    monthStart(month),
    monthEnd(month),
    today,
  );
  const r = computeBudget({
    month,
    timeZone: tz,
    baseCurrency: pc.settings.baseCurrency,
    plan: lines.map((l) => ({ id: l.id, kind: l.kind as 'INCOME', label: l.label, categoryId: l.categoryId, accountId: l.accountId, planned: dec(l.planned) })),
    transactions: pc.ledger,
    categories: catRows.map((c) => ({ id: c.id, parentId: c.parentId, name: c.name, nature: c.nature as CategoryNature })),
    manualActuals: manual.map((m) => ({ kind: m.kind as 'INCOME', categoryId: m.categoryId, accountId: m.accountId, amount: dec(m.amount), note: m.note })),
    fx: pc.fx,
    ledgerStartDate: pc.settings.ledgerStartDate,
    today,
    forecast,
  });
  const section = (sec: BudgetResult['income']) => ({
    planned: sec.planned.toFixed(),
    actual: v(sec.actual),
    lines: sec.lines.map((l) => ({
      id: l.line.id,
      kind: l.line.kind,
      label: l.line.label,
      categoryId: l.line.categoryId ?? null,
      accountId: l.line.accountId ?? null,
      planned: l.planned.toFixed(),
      actual: v(l.actual),
      source: l.source,
      variance: l.variance?.toFixed() ?? null,
      progress: l.progress?.toFixed() ?? null,
      status: l.status,
      expectedRecurring: l.expectedRecurring.toFixed(),
    })),
  });
  const review = reviewRows[0];
  return {
    month,
    period: r.period,
    coverage: r.coverage,
    sections: { income: section(r.income), savings: section(r.savings), expenses: section(r.expenses), transfersIn: section(r.transfersIn) },
    unplanned: r.unplanned.map((u) => ({ categoryId: u.categoryId, name: u.name, side: u.side, actual: u.actual.toFixed() })),
    investmentIncome: r.investmentIncome.toFixed(),
    unallocatedPlan: r.unallocatedPlan.toFixed(),
    remaining: { planned: r.remaining.planned.toFixed(), actual: v(r.remaining.actual) },
    savingsRate: { planned: r.savingsRate.planned?.toFixed() ?? null, actual: v(r.savingsRate.actual as never) },
    forecast: forecast.map((f) => ({ ruleId: f.ruleId, name: f.name, kind: f.kind, date: f.date, amount: f.amount.toFixed(), currency: f.currency, status: f.status })),
    review: review ? { wentWell: review.wentWell, overBudget: review.overBudget, why: review.why, nextActions: review.nextActions, tradingReview: review.tradingReview, mood: review.mood } : null,
    quality: r.quality,
  };
}
