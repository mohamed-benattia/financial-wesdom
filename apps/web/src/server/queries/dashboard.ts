import 'server-only';
import {
  type Dec,
  type NetWorthChange,
  type Valued,
  ZERO,
  addMonthsToKey,
  decomposeNetWorthChange,
  localDateOf,
  mergeQuality,
  monthInstantRange,
  qualityIssue,
  scopeEffects,
  sumValued,
} from '@fcc/engine';
import { inArray } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { budgetManualActuals } from '../db/schema';
import { type ValuedDTO, s, v } from './dto';
import { goalsOverview } from './goals';
import { type NetWorthDTO, type PortfolioContext, type PortfolioValuation, netWorthDTO, valuePortfolio } from './portfolio';

export const PERIODS = { month: 'This month', '3m': '3 months', ytd: 'Year to date', '12m': '12 months', all: 'All time' } as const;
export type PeriodKey = keyof typeof PERIODS;
export const isPeriod = (x: string | undefined): x is PeriodKey => !!x && Object.hasOwn(PERIODS, x);

/** First instant with any recorded fact (transaction or statement). */
function firstFactAt(pc: PortfolioContext): Date | null {
  let min: number | null = null;
  for (const t of pc.ledger) if (min === null || t.occurredAt.getTime() < min) min = t.occurredAt.getTime();
  for (const x of pc.snapshots) if (min === null || x.at.getTime() < min) min = x.at.getTime();
  return min === null ? null : new Date(min);
}

/**
 * Period = whole calendar months up to now. `start` is the instant just before the first month
 * (net worth "as of" the start), so flows in (start, end] are exactly the period's flows.
 */
export function periodBounds(key: PeriodKey, pc: PortfolioContext, now: Date): { start: Date; end: Date; months: string[] } {
  const tz = pc.settings.timeZone;
  const current = localDateOf(now, tz).slice(0, 7);
  let first = current;
  if (key === '3m') first = addMonthsToKey(current, -2);
  else if (key === 'ytd') first = `${current.slice(0, 4)}-01`;
  else if (key === '12m') first = addMonthsToKey(current, -11);
  else if (key === 'all') {
    const f = firstFactAt(pc);
    if (f) first = localDateOf(f, tz).slice(0, 7);
  }
  const months: string[] = [];
  for (let m = first; m <= current; m = addMonthsToKey(m, 1)) months.push(m);
  return { start: new Date(monthInstantRange(first, tz).start.getTime() - 1), end: now, months };
}

function historyPoints(start: Date, end: Date, months: string[], tz: string): Date[] {
  const points = [start];
  if (months.length <= 1) {
    for (let t = start.getTime() + 7 * 86_400_000; t < end.getTime(); t += 7 * 86_400_000) points.push(new Date(t));
  } else {
    const step = months.length > 60 ? 3 : 1;
    months.slice(0, -1).forEach((m, i) => {
      if ((i + 1) % step === 0 || i === months.length - 2) points.push(new Date(monthInstantRange(m, tz).end.getTime() - 1));
    });
  }
  points.push(end);
  return points;
}

export interface ChangeDTO {
  start: ValuedDTO;
  end: ValuedDTO;
  change: ValuedDTO;
  income: string;
  expenses: string;
  externalTransfers: string;
  tradingRealized: string;
  investmentIncomeAndCosts: string;
  thirdParty: string;
  unexplained: string;
  marketAndValuation: ValuedDTO;
  quality: ValuedDTO['quality'];
}

const changeDTO = (c: NetWorthChange): ChangeDTO => ({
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
});

export interface DashboardDTO {
  period: { key: PeriodKey; label: string; start: string; end: string };
  netWorth: NetWorthDTO;
  change: ChangeDTO;
  savingsRate: string | null;
  /** Expenses of the period as a positive amount (refunds deducted). */
  spent: string;
  unrealized: ValuedDTO;
  realized: { total: ValuedDTO; trading: string; investments: ValuedDTO; incomeAndCosts: string };
  history: Array<{ at: string; netWorth: string | null; savingsOnly: string | null; results: string | null }>;
  cashflow: Array<{ month: string; income: string | null; expenses: string | null; saved: string | null; source: 'LEDGER' | 'MONTHLY_FIGURES' | 'NONE'; savingsRate: string | null }>;
  accounts: Array<{ id: string; name: string; reportingClass: string; value: ValuedDTO }>;
  goals: Array<{ id: string; name: string; current: ValuedDTO; target: string | null; progress: string | null; status: string; targetDate: string | null }>;
  issues: Array<{ code: string; status: string; message: string }>;
  empty: boolean;
}

export async function dashboard(db: DbOrTx, pc: PortfolioContext, pv: PortfolioValuation, periodKey: PeriodKey, now: Date): Promise<DashboardDTO> {
  const { baseCurrency, timeZone } = pc.settings;
  const { start, end, months } = periodBounds(periodKey, pc, now);
  const scope = new Set(pc.infos.filter((a) => a.includeInNetWorth).map((a) => a.id));
  const effects = scopeEffects(pc.ledger, scope, { baseCurrency });
  const within = (from: Date, to: Date) => effects.filter((e) => e.transaction.occurredAt > from && e.transaction.occurredAt <= to);
  const opts = { baseCurrency, fx: pc.fx, timeZone };

  // ---- net worth history: valued at each point with the prices & rates known for that date -------
  const startNW = valuePortfolio(pc, start).netWorth.total;
  const history = historyPoints(start, end, months, timeZone).map((at) => {
    const nw = at.getTime() === end.getTime() ? pv.netWorth.total : valuePortfolio(pc, at).netWorth.total;
    const d = decomposeNetWorthChange(startNW, nw, within(start, at), opts);
    // What net worth would be with savings & transfers only (no trading, investment or market result).
    const savingsOnly = startNW.value === null ? null : startNW.value.plus(d.income).plus(d.expenses).plus(d.externalTransfers);
    return { at: at.toISOString(), netWorth: s(nw.value), savingsOnly: s(savingsOnly), results: nw.value !== null && savingsOnly !== null ? nw.value.minus(savingsOnly).toFixed() : null };
  });

  const change = decomposeNetWorthChange(startNW, pv.netWorth.total, within(start, end), opts);
  const savingsRate = change.income.greaterThan(0) ? change.income.plus(change.expenses).div(change.income).toFixed() : null;

  // ---- income & expenses per month (monthly figures before tracking started) ---------------------
  const ledgerStartMonth = pc.settings.ledgerStartDate?.slice(0, 7) ?? null;
  const manualMonths = months.filter((m) => ledgerStartMonth !== null && m < ledgerStartMonth);
  const manual = manualMonths.length ? await db.select().from(budgetManualActuals).where(inArray(budgetManualActuals.month, manualMonths)) : [];
  const cashflow: DashboardDTO['cashflow'] = months.map((m) => {
    let income = ZERO;
    let expenses = ZERO;
    let source: DashboardDTO['cashflow'][number]['source'] = 'LEDGER';
    if (manualMonths.includes(m)) {
      const rows = manual.filter((r) => r.month === m);
      if (!rows.length) return { month: m, income: null, expenses: null, saved: null, source: 'NONE', savingsRate: null };
      source = 'MONTHLY_FIGURES';
      for (const r of rows) {
        if (r.kind === 'INCOME') income = income.plus(r.amount);
        else if (r.kind === 'EXPENSE') expenses = expenses.plus(r.amount);
      }
    } else {
      const r = monthInstantRange(m, timeZone);
      const d = decomposeNetWorthChange({ value: ZERO, quality: startNW.quality }, { value: ZERO, quality: startNW.quality }, within(new Date(r.start.getTime() - 1), new Date(r.end.getTime() - 1)), opts);
      income = d.income;
      expenses = d.expenses.negated();
    }
    return { month: m, income: income.toFixed(), expenses: expenses.toFixed(), saved: income.minus(expenses).toFixed(), source, savingsRate: income.greaterThan(0) ? income.minus(expenses).div(income).toFixed() : null };
  });

  // ---- unrealised now, realised in the period ----------------------------------------------------
  const included = pc.infos.filter((a) => scope.has(a.id));
  const unrealized = sumValued(
    included.flatMap((a) => {
      const val = pv.valuations.get(a.id)!;
      const parts: Array<Valued<Dec>> = val.holdings.filter((h) => !h.quantity.isZero()).map((h) => h.unrealizedBase);
      if (a.isTrading) parts.push(val.openPnlBase);
      return parts;
    }),
    'Unrealised P&L',
  );
  const disposals = pv.positions.filter((p) => scope.has(p.accountId)).flatMap((p) => p.disposals.filter((d) => d.at > start && d.at <= end));
  const investmentsRealized = sumValued(
    disposals.map((d) => (d.realizedBase === null ? { value: null, quality: { status: 'MISSING' as const, issues: [{ code: 'REALIZED_FX_MISSING', status: 'MISSING' as const, message: 'A sale could not be converted to the base currency.' }] } } : { value: d.realizedBase, quality: { status: 'OK' as const, issues: [] } })),
    'Realised gains on investments',
  );

  const investmentsRealizedV: Valued<Dec> = disposals.length ? investmentsRealized : { value: ZERO, quality: { status: 'OK', issues: [] } };

  // ---- accounts, goals, data quality -------------------------------------------------------------
  const accounts = pc.accounts
    .filter((a) => !a.archivedAt && scope.has(a.id))
    .map((a) => ({ id: a.id, name: a.name, reportingClass: a.reportingClass, value: v(pv.valuations.get(a.id)!.personalValueBase) }))
    .sort((x, y) => Math.abs(Number(y.value.value ?? 0)) - Math.abs(Number(x.value.value ?? 0)));
  const g = await goalsOverview(db, pc, pv, now);
  const goals = g.goals
    .filter((x) => x.status === 'ACTIVE')
    .slice(0, 4)
    .map((x) => ({ id: x.id, name: x.name, current: x.current, target: x.target, progress: x.progress, status: x.goalStatus, targetDate: x.targetDate }));
  let quality = mergeQuality(pv.netWorth.total.quality, change.quality);
  if (!change.unexplained.isZero()) {
    quality = mergeQuality(quality, qualityIssue('UNEXPLAINED_ADJUSTMENTS', 'OK', 'Some balance adjustments in this period have no explanation (shown as “unexplained”).'));
  }
  const seen = new Set<string>();
  const issues = quality.issues.filter((i) => (seen.has(i.message) ? false : (seen.add(i.message), true))).map((i) => ({ code: i.code, status: i.status, message: i.message }));

  return {
    period: { key: periodKey, label: PERIODS[periodKey], start: start.toISOString(), end: end.toISOString() },
    netWorth: netWorthDTO(pv.netWorth),
    change: changeDTO(change),
    savingsRate,
    spent: change.expenses.negated().toFixed(),
    unrealized: v(unrealized),
    realized: {
      total: v(sumValued([{ value: change.tradingRealized, quality: { status: 'OK', issues: [] } }, investmentsRealizedV], 'Realised')),
      trading: change.tradingRealized.toFixed(),
      investments: v(investmentsRealizedV),
      incomeAndCosts: change.investmentIncomeAndCosts.toFixed(),
    },
    history,
    cashflow,
    accounts,
    goals,
    issues,
    empty: pc.accounts.length === 0,
  };
}
