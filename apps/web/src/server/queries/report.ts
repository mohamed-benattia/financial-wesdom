import 'server-only';
import {
  type Dec,
  type Valued,
  ZERO,
  addMonthsToKey,
  buildUnits,
  computeStats,
  convertUnits,
  dec,
  decomposeNetWorthChange,
  isMonthKey,
  localDateOf,
  monthInstantRange,
  scopeEffects,
  sumValued,
} from '@fcc/engine';
import { inArray } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { budgetManualActuals, categories, monthlyReviews } from '../db/schema';
import { budgetView } from './budget';
import { type ChangeDTO } from './dashboard';
import { type ValuedDTO, s, v } from './dto';
import { type PortfolioContext, valuePortfolio } from './portfolio';
import { type StatsDTO, loadTrading, statsDTO } from './trading';

export type ReportKind = 'month' | 'quarter' | 'year';

export interface ReportPeriod {
  kind: ReportKind;
  key: string;
  label: string;
  months: string[];
  /** Instant just before the period (exclusive bound); net worth "at start" is valued here. */
  start: Date;
  /** Inclusive end: end of the last month, or now for the current (partial) period. */
  end: Date;
  partial: boolean;
  prevKey: string;
  nextKey: string | null;
}

const QUARTER = /^(\d{4})-Q([1-4])$/;
const YEAR = /^\d{4}$/;

/** Parse ?kind=&key= (defaults: the last complete month). Future periods are clamped to the current one. */
export function reportPeriod(kindParam: string | undefined, keyParam: string | undefined, now: Date, timeZone: string, locale: string): ReportPeriod {
  const current = localDateOf(now, timeZone).slice(0, 7);
  const kind: ReportKind = kindParam === 'quarter' || kindParam === 'year' ? kindParam : 'month';
  const quarterOf = (m: string) => `${m.slice(0, 4)}-Q${Math.floor((Number(m.slice(5, 7)) - 1) / 3) + 1}`;
  let first: string;
  let count: number;
  let key: string;
  if (kind === 'month') {
    key = keyParam && isMonthKey(keyParam) ? keyParam : addMonthsToKey(current, -1);
    first = key;
    count = 1;
  } else if (kind === 'quarter') {
    const m = keyParam ? QUARTER.exec(keyParam) : null;
    key = m ? keyParam! : quarterOf(addMonthsToKey(current, -3));
    const [, y, q] = QUARTER.exec(key)!;
    first = `${y}-${String((Number(q) - 1) * 3 + 1).padStart(2, '0')}`;
    count = 3;
  } else {
    key = keyParam && YEAR.test(keyParam) ? keyParam : String(Number(current.slice(0, 4)) - 1);
    first = `${key}-01`;
    count = 12;
  }
  if (first > current) return reportPeriod(kind, kind === 'month' ? current : kind === 'quarter' ? quarterOf(current) : current.slice(0, 4), now, timeZone, locale);
  const months = Array.from({ length: count }, (_, i) => addMonthsToKey(first, i)).filter((m) => m <= current);
  const last = months.at(-1)!;
  const lastEnd = new Date(monthInstantRange(last, timeZone).end.getTime() - 1);
  const partial = lastEnd.getTime() > now.getTime();
  const step = (dir: 1 | -1) => {
    if (kind === 'month') return addMonthsToKey(key, dir);
    if (kind === 'quarter') return quarterOf(addMonthsToKey(first, 3 * dir));
    return String(Number(key) + dir);
  };
  const next = step(1);
  const nextFirst = kind === 'month' ? next : kind === 'quarter' ? `${next.slice(0, 4)}-${String((Number(next.slice(6)) - 1) * 3 + 1).padStart(2, '0')}` : `${next}-01`;
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const label = kind === 'month' ? monthName.format(new Date(`${key}-15T00:00:00Z`)) : kind === 'quarter' ? `Q${key.slice(6)} ${key.slice(0, 4)}` : key;
  return {
    kind,
    key,
    label,
    months,
    start: new Date(monthInstantRange(first, timeZone).start.getTime() - 1),
    end: partial ? now : lastEnd,
    partial,
    prevKey: step(-1),
    nextKey: nextFirst <= current ? next : null,
  };
}

export interface CategoryRow {
  categoryId: string | null;
  name: string;
  parent: string | null;
  amount: string;
}

export interface ReportDTO {
  period: Omit<ReportPeriod, 'start' | 'end'> & { start: string; end: string };
  change: ChangeDTO;
  totals: { income: string; expenses: string; saved: string; savingsRate: string | null; fromMonthlyFigures: string[] };
  income: CategoryRow[];
  expenses: CategoryRow[];
  budget: {
    sections: Array<{ key: string; title: string; planned: string; actual: ValuedDTO }>;
    lines: Array<{ section: string; label: string; planned: string; actual: string | null; variance: string | null }>;
  };
  trading: { accounts: number; stats: StatsDTO | null; realized: string; currency: string; /** Ledger result not explained by trades closed in the period (summary adjustments, unlinked fees). */ other: string };
  investments: { accounts: number; start: ValuedDTO; end: ValuedDTO; contributions: string; incomeAndCosts: string; realized: ValuedDTO };
  accounts: Array<{ id: string; name: string; reportingClass: string; start: ValuedDTO; end: ValuedDTO }>;
  observations: Array<{ month: string; wentWell: string | null; overBudget: string | null; why: string | null; nextActions: string | null; tradingReview: string | null; mood: number | null }>;
  issues: Array<{ status: string; message: string }>;
}

const toBase = (pc: PortfolioContext, amount: Dec, currency: string, amountBase: Dec | null, day: string): Dec | null =>
  amountBase ?? (currency === pc.settings.baseCurrency ? amount : pc.fx.convert(amount, currency, pc.settings.baseCurrency, day).value);

export async function buildReport(db: DbOrTx, pc: PortfolioContext, period: ReportPeriod, now: Date): Promise<ReportDTO> {
  const { baseCurrency, timeZone } = pc.settings;
  const { start, end, months } = period;
  const opts = { baseCurrency, fx: pc.fx, timeZone };
  const issues: ReportDTO['issues'] = [];
  const inPeriod = (at: Date) => at > start && at <= end;

  // ---- net worth at both ends + what changed it --------------------------------------------------
  const pvStart = valuePortfolio(pc, start);
  const pvEnd = valuePortfolio(pc, end);
  const scope = new Set(pc.infos.filter((a) => a.includeInNetWorth).map((a) => a.id));
  const effects = scopeEffects(pc.ledger, scope, { baseCurrency }).filter((e) => inPeriod(e.transaction.occurredAt));
  const c = decomposeNetWorthChange(pvStart.netWorth.total, pvEnd.netWorth.total, effects, opts);
  const change: ChangeDTO = {
    start: v(c.start),
    end: v(c.end),
    change: v(c.change),
    income: c.income.toFixed(),
    expenses: c.expenses.toFixed(),
    externalTransfers: c.externalTransfers.toFixed(),
    tradingRealized: c.tradingRealized.toFixed(),
    investmentIncomeAndCosts: c.investmentIncomeAndCosts.toFixed(),
    thirdParty: c.thirdParty.toFixed(),
    unexplained: c.unexplained.toFixed(),
    marketAndValuation: v(c.marketAndValuation),
    quality: c.quality,
  };
  for (const i of c.quality.issues) issues.push({ status: i.status, message: i.message });

  // ---- income & expenses by category (monthly figures before tracking started) --------------------
  const catRows = await db.select({ id: categories.id, name: categories.name, parentId: categories.parentId }).from(categories);
  const catName = new Map(catRows.map((r) => [r.id, r.name]));
  const catParent = new Map(catRows.map((r) => [r.id, r.parentId]));
  const ledgerStartMonth = pc.settings.ledgerStartDate?.slice(0, 7) ?? null;
  const figureMonths = months.filter((m) => ledgerStartMonth !== null && m < ledgerStartMonth);
  const incomeBy = new Map<string, Dec>();
  const expenseBy = new Map<string, Dec>();
  const add = (map: Map<string, Dec>, key: string, x: Dec) => map.set(key, (map.get(key) ?? ZERO).plus(x));
  for (const e of effects) {
    const month = localDateOf(e.transaction.occurredAt, timeZone).slice(0, 7);
    if (figureMonths.includes(month)) continue; // covered by monthly figures
    for (const comp of e.components) {
      const isIncome = comp.bucket === 'INCOME' || comp.bucket === 'EMPLOYER_CONTRIBUTION';
      const isExpense = comp.bucket === 'EXPENSE' || comp.bucket === 'TAX';
      if (!isIncome && !isExpense) continue;
      const x = toBase(pc, comp.amount, comp.currency, comp.amountBase, localDateOf(e.transaction.occurredAt, timeZone));
      if (x === null) {
        issues.push({ status: 'ESTIMATED', message: `A ${isIncome ? 'income' : 'expense'} entry on ${localDateOf(e.transaction.occurredAt, timeZone)} has no exchange rate and is left out of the category totals.` });
        continue;
      }
      if (isIncome) add(incomeBy, comp.categoryId ?? '', x);
      else add(expenseBy, comp.categoryId ?? '', x.negated());
    }
  }
  const usedFigureMonths: string[] = [];
  if (figureMonths.length) {
    const rows = await db.select().from(budgetManualActuals).where(inArray(budgetManualActuals.month, figureMonths));
    for (const r of rows) {
      if (r.kind === 'INCOME') add(incomeBy, r.categoryId ?? '', dec(r.amount));
      else if (r.kind === 'EXPENSE') add(expenseBy, r.categoryId ?? '', dec(r.amount));
      else continue;
      if (!usedFigureMonths.includes(r.month)) usedFigureMonths.push(r.month);
    }
    const missing = figureMonths.filter((m) => !usedFigureMonths.includes(m));
    if (missing.length) issues.push({ status: 'MISSING', message: `No income or expense data for ${missing.join(', ')} (before transaction tracking started and no monthly figures recorded).` });
  }
  const rowsOf = (map: Map<string, Dec>): CategoryRow[] =>
    [...map.entries()]
      .filter(([, x]) => !x.isZero())
      .map(([id, x]) => {
        const parentId = id ? catParent.get(id) : null;
        return { categoryId: id || null, name: id ? (catName.get(id) ?? '?') : 'Uncategorised', parent: parentId ? (catName.get(parentId) ?? null) : null, amount: x.toFixed() };
      })
      .sort((a, b) => dec(b.amount).comparedTo(dec(a.amount)));
  const income = [...incomeBy.values()].reduce((t, x) => t.plus(x), ZERO);
  const expenses = [...expenseBy.values()].reduce((t, x) => t.plus(x), ZERO);

  // ---- budget: planned vs actual, summed over the months ------------------------------------------
  const views = await Promise.all(months.map((m) => budgetView(db, pc, m, now)));
  const sectionKeys = [
    ['income', 'Income'],
    ['savings', 'Savings & investing'],
    ['expenses', 'Expenses'],
  ] as const;
  const sections = sectionKeys.map(([key, title]) => ({
    key,
    title,
    planned: views.reduce((t, b) => t.plus(b.sections[key].planned), ZERO).toFixed(),
    actual: v(sumValued(views.map((b) => ({ value: b.sections[key].actual.value === null ? null : dec(b.sections[key].actual.value), quality: b.sections[key].actual.quality }) as Valued<Dec>), title)),
  }));
  const lineMap = new Map<string, { section: string; label: string; planned: Dec; actual: Dec | null }>();
  for (const b of views) {
    for (const [key, title] of sectionKeys) {
      for (const l of b.sections[key].lines) {
        const k = `${key}:${l.categoryId ?? l.accountId ?? l.label}`;
        const cur = lineMap.get(k) ?? { section: title, label: l.label, planned: ZERO, actual: ZERO };
        cur.planned = cur.planned.plus(l.planned);
        cur.actual = cur.actual === null || l.actual.value === null ? null : cur.actual.plus(l.actual.value);
        lineMap.set(k, cur);
      }
    }
  }
  const lines = [...lineMap.values()].map((l) => ({ section: l.section, label: l.label, planned: l.planned.toFixed(), actual: s(l.actual), variance: l.actual === null ? null : l.actual.minus(l.planned).toFixed() }));

  // ---- trading: trades closed in the period ------------------------------------------------------
  const tradingIds = pc.infos.filter((a) => a.isTrading).map((a) => a.id);
  let trading: ReportDTO['trading'] = { accounts: tradingIds.length, stats: null, realized: c.tradingRealized.toFixed(), currency: baseCurrency, other: c.tradingRealized.toFixed() };
  if (tradingIds.length) {
    const data = await loadTrading(db, tradingIds);
    let units = buildUnits(data.positions, data.ideas, { mode: 'IDEA', breakEvenAmount: dec(pc.settings.trading.breakEvenAmount) });
    if (new Set(units.map((u) => u.currency)).size > 1 || units.some((u) => u.currency !== baseCurrency)) units = convertUnits(units, pc.fx, baseCurrency, timeZone);
    const closed = units.filter((u) => u.closedAt && inPeriod(u.closedAt));
    const stats = closed.length ? computeStats(closed, { timeZone }) : null;
    trading = { ...trading, stats: stats ? statsDTO(stats) : null, other: stats ? c.tradingRealized.minus(stats.netPnl).toFixed() : c.tradingRealized.toFixed() };
  }

  // ---- long-term investments -----------------------------------------------------------------------
  const lt = pc.infos.filter((a) => a.reportingClass === 'LONG_TERM');
  const ltIds = new Set(lt.map((a) => a.id));
  let contributions = ZERO;
  let incomeAndCosts = ZERO;
  for (const e of scopeEffects(pc.ledger, ltIds, { baseCurrency })) {
    if (!inPeriod(e.transaction.occurredAt)) continue;
    for (const comp of e.components) {
      const x = toBase(pc, comp.amount, comp.currency, comp.amountBase, localDateOf(e.transaction.occurredAt, timeZone));
      if (x === null) continue;
      if (comp.flowClass === 'EXTERNAL') contributions = contributions.plus(x);
      else if (comp.bucket === 'INVESTMENT_INCOME' || comp.bucket === 'INVESTMENT_COST') incomeAndCosts = incomeAndCosts.plus(x);
    }
  }
  const disposals = pvEnd.positions.filter((p) => ltIds.has(p.accountId)).flatMap((p) => p.disposals.filter((d) => inPeriod(d.at)));
  const realized: Valued<Dec> = disposals.some((d) => d.realizedBase === null)
    ? { value: disposals.reduce((t, d) => (d.realizedBase ? t.plus(d.realizedBase) : t), ZERO), quality: { status: 'ESTIMATED', issues: [{ code: 'REALIZED_FX_MISSING', status: 'ESTIMATED', message: 'Some sales could not be converted to the base currency and are left out.' }] } }
    : { value: disposals.reduce((t, d) => t.plus(d.realizedBase!), ZERO), quality: { status: 'OK', issues: [] } };
  const investments = {
    accounts: lt.length,
    start: v(sumValued(lt.map((a) => pvStart.valuations.get(a.id)!.personalValueBase), 'Investments at start')),
    end: v(sumValued(lt.map((a) => pvEnd.valuations.get(a.id)!.personalValueBase), 'Investments at end')),
    contributions: contributions.toFixed(),
    incomeAndCosts: incomeAndCosts.toFixed(),
    realized: v(realized),
  };

  const accounts = pc.accounts
    .filter((a) => scope.has(a.id) && (!a.archivedAt || a.archivedAt > start))
    .map((a) => ({ id: a.id, name: a.name, reportingClass: a.reportingClass, start: v(pvStart.valuations.get(a.id)!.personalValueBase), end: v(pvEnd.valuations.get(a.id)!.personalValueBase) }));

  const observations = (await db.select().from(monthlyReviews).where(inArray(monthlyReviews.month, months)))
    .sort((a, b) => (a.month < b.month ? -1 : 1))
    .map((r) => ({ month: r.month, wentWell: r.wentWell, overBudget: r.overBudget, why: r.why, nextActions: r.nextActions, tradingReview: r.tradingReview, mood: r.mood }));

  const seen = new Set<string>();
  return {
    period: { ...period, start: start.toISOString(), end: end.toISOString() },
    change,
    totals: { income: income.toFixed(), expenses: expenses.toFixed(), saved: income.minus(expenses).toFixed(), savingsRate: income.greaterThan(0) ? income.minus(expenses).div(income).toFixed() : null, fromMonthlyFigures: usedFigureMonths.sort() },
    income: rowsOf(incomeBy),
    expenses: rowsOf(expenseBy),
    budget: { sections, lines },
    trading,
    investments,
    accounts,
    observations,
    issues: issues.filter((i) => (seen.has(i.message) ? false : (seen.add(i.message), true))),
  };
}
