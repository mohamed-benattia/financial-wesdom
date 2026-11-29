import { type Dec, ZERO, safeDiv } from '../core/decimal';
import { type LocalDate, type MonthKey, localDateOf, monthEnd, monthInstantRange, monthStart } from '../core/dates';
import { type Quality, type Valued, OK, mergeQuality, qualityIssue } from '../core/quality';
import type { FxTable } from '../fx/fx-table';
import { scopeEffect } from '../ledger/flows';
import type { CategoryNature, LedgerLine, LedgerTransaction } from '../ledger/types';
import type { ForecastItem } from './recurring';

/**
 * Plan line kinds:
 *  INCOME      – planned income for a category (salary, Airbnb …)
 *  EXPENSE     – planned spending for a category (incl. its sub-categories)
 *  SAVINGS     – planned net contribution to one of your accounts (Livret A, PEG, PEA, trading)
 *  TRANSFER_IN – planned money taken OUT of one of your accounts to spend (e.g. a trading
 *                withdrawal). Shown separately: it is capital, never income.
 */
export type BudgetLineKind = 'INCOME' | 'EXPENSE' | 'SAVINGS' | 'TRANSFER_IN';

export interface BudgetPlanLine {
  id: string;
  kind: BudgetLineKind;
  label: string;
  categoryId?: string | null;
  accountId?: string | null;
  planned: Dec;
}

export interface CategoryNode {
  id: string;
  parentId: string | null;
  name: string;
  nature: CategoryNature;
}

/** Monthly aggregate entered or imported for months without transaction-level data (e.g. the Excel workbook). */
export interface ManualActual {
  kind: BudgetLineKind;
  categoryId?: string | null;
  accountId?: string | null;
  amount: Dec;
  note?: string | null;
}

export interface BudgetInput {
  month: MonthKey;
  timeZone: string;
  baseCurrency: string;
  plan: BudgetPlanLine[];
  transactions: LedgerTransaction[];
  categories: CategoryNode[];
  manualActuals?: ManualActual[];
  fx: FxTable;
  /** First day with transaction-level tracking. Earlier days rely on manual actuals. null = ledger covers everything. */
  ledgerStartDate?: LocalDate | null;
  today: LocalDate;
  /** Recurring forecast items (any range — filtered to the month). */
  forecast?: ForecastItem[];
}

export type LineStatus = 'NO_DATA' | 'NO_PLAN' | 'ON_TRACK' | 'UNDER' | 'OVER';

export interface BudgetLineResult {
  line: BudgetPlanLine;
  planned: Dec;
  /** null when not recorded (never 0 by default). */
  actual: Valued<Dec>;
  source: 'LEDGER' | 'MANUAL' | 'LEDGER+MANUAL' | 'NONE';
  /** actual − planned, one convention everywhere (expenses: positive = overspent). */
  variance: Dec | null;
  progress: Dec | null;
  status: LineStatus;
  /** Recurring items expected this month but not yet confirmed. */
  expectedRecurring: Dec;
}

export interface BudgetSection {
  lines: BudgetLineResult[];
  planned: Dec;
  actual: Valued<Dec>;
}

export interface BudgetResult {
  month: MonthKey;
  period: 'PAST' | 'CURRENT' | 'FUTURE';
  coverage: 'LEDGER' | 'PARTIAL' | 'MANUAL_ONLY';
  income: BudgetSection;
  expenses: BudgetSection;
  savings: BudgetSection;
  transfersIn: BudgetSection;
  /** Ledger activity in categories without a plan line. */
  unplanned: Array<{ categoryId: string; name: string; nature: CategoryNature; side: 'INCOME' | 'EXPENSE'; actual: Dec }>;
  /** Passive income (dividends/interest) — informational, not budget income. */
  investmentIncome: Dec;
  /** Planned income + transfers in − savings − expenses. Negative = plan over-allocated. */
  unallocatedPlan: Dec;
  /** "Reste du mois": income + transfers in − savings − expenses. */
  remaining: { planned: Dec; actual: Valued<Dec> };
  /** (income − expenses) / income. */
  savingsRate: { planned: Dec | null; actual: Valued<Dec> };
  quality: Quality;
}

export function computeBudget(input: BudgetInput): BudgetResult {
  const { month, timeZone: tz, baseCurrency } = input;
  const first = monthStart(month);
  const last = monthEnd(month);
  const period: BudgetResult['period'] = input.today < first ? 'FUTURE' : input.today > last ? 'PAST' : 'CURRENT';
  const ls = input.ledgerStartDate ?? null;
  const coverage: BudgetResult['coverage'] = ls === null || ls <= first ? 'LEDGER' : ls > last ? 'MANUAL_ONLY' : 'PARTIAL';
  let quality: Quality = OK;
  if (coverage === 'PARTIAL') {
    quality = mergeQuality(quality, qualityIssue('PARTIAL_LEDGER_MONTH', 'ESTIMATED', `Transaction tracking starts on ${ls}: earlier days of ${month} rely on manual figures.`));
  }

  const catById = new Map(input.categories.map((c) => [c.id, c]));
  const { start, end } = monthInstantRange(month, tz);
  const txs = input.transactions.filter((t) => t.occurredAt >= start && t.occurredAt < end);

  /** Lines (plan line ids or unplanned keys) with amounts that could not be expressed in the base currency. */
  const unconvertible = new Map<string, Quality>();
  const toBase = (amount: Dec, currency: string, amountBase: Dec | null | undefined, at: Date): Valued<Dec> => {
    if (amountBase !== null && amountBase !== undefined) return { value: amountBase, quality: OK }; // executed rate
    if (currency === baseCurrency) return { value: amount, quality: OK };
    const c = input.fx.convert(amount, currency, baseCurrency, localDateOf(at, tz));
    quality = mergeQuality(quality, c.quality.status === 'MISSING' ? qualityIssue(c.quality.issues[0]?.code ?? 'FX_MISSING', 'ESTIMATED', c.quality.issues[0]?.message ?? 'Missing FX rate') : c.quality);
    return c;
  };

  /** Walk up the category tree, guarding against cycles in user data. */
  const ancestors = (categoryId: string): CategoryNode[] => {
    const out: CategoryNode[] = [];
    const seen = new Set<string>();
    for (let c: CategoryNode | undefined = catById.get(categoryId); c && !seen.has(c.id); c = c.parentId ? catById.get(c.parentId) : undefined) {
      seen.add(c.id);
      out.push(c);
    }
    return out;
  };

  // ---- category actuals (ledger) -------------------------------------------------------
  const planFor = new Map<string, BudgetPlanLine>(); // categoryId → line (INCOME/EXPENSE)
  for (const l of input.plan) if ((l.kind === 'INCOME' || l.kind === 'EXPENSE') && l.categoryId) planFor.set(l.categoryId, l);
  const resolvePlanLine = (categoryId: string): BudgetPlanLine | null => {
    for (const c of ancestors(categoryId)) {
      const l = planFor.get(c.id);
      if (l) return l;
    }
    return null;
  };
  const ledgerByLine = new Map<string, Dec>();
  const unplanned = new Map<string, { categoryId: string; name: string; nature: CategoryNature; side: 'INCOME' | 'EXPENSE'; actual: Dec }>();
  let investmentIncome = ZERO;
  const add = (map: Map<string, Dec>, key: string, v: Dec) => map.set(key, (map.get(key) ?? ZERO).plus(v));

  for (const tx of txs) {
    for (const line of tx.lines) {
      if (line.kind !== 'CATEGORY' || !line.categoryId || !line.nature) continue;
      const isIncome = line.nature === 'INCOME' || line.nature === 'EMPLOYER_CONTRIBUTION';
      const isExpense = line.nature === 'EXPENSE' || line.nature === 'TAX';
      if (!isIncome && !isExpense && line.nature !== 'INVESTMENT_INCOME') continue; // trading, bonus, opening … are not budget items
      const converted = toBase(line.amount, line.currency, line.amountBase, tx.occurredAt);
      const planLine = isIncome || isExpense ? resolvePlanLine(line.categoryId) : null;
      const top = ancestors(line.categoryId).at(-1);
      const side: 'INCOME' | 'EXPENSE' = isIncome ? 'INCOME' : 'EXPENSE';
      // Unplanned amounts are grouped by top-level category AND side (income never mixes with expenses).
      const targetKey = line.nature === 'INVESTMENT_INCOME' ? 'investment-income' : planLine && (planLine.kind === 'INCOME') === isIncome ? planLine.id : `unplanned:${top?.id ?? line.categoryId}:${side}`;
      if (converted.value === null) {
        unconvertible.set(targetKey, mergeQuality(unconvertible.get(targetKey), converted.quality));
        continue;
      }
      const amount = converted.value;
      if (line.nature === 'INVESTMENT_INCOME') {
        investmentIncome = investmentIncome.minus(amount);
        continue;
      }
      const value = isIncome ? amount.negated() : amount;
      if (planLine && (planLine.kind === 'INCOME') === isIncome) add(ledgerByLine, planLine.id, value);
      else {
        const u = unplanned.get(targetKey) ?? { categoryId: top?.id ?? line.categoryId, name: top?.name ?? line.categoryId, nature: line.nature, side, actual: ZERO };
        u.actual = u.actual.plus(value);
        unplanned.set(targetKey, u);
      }
    }
  }

  // ---- account flows (savings / transfers in) ----------------------------------------------
  const accountLines = input.plan.filter((l) => (l.kind === 'SAVINGS' || l.kind === 'TRANSFER_IN') && l.accountId);
  const hasTransferIn = new Set(accountLines.filter((l) => l.kind === 'TRANSFER_IN').map((l) => l.accountId!));
  const hasSavings = new Set(accountLines.filter((l) => l.kind === 'SAVINGS').map((l) => l.accountId!));
  const grossIn = new Map<string, Dec>();
  const grossOut = new Map<string, Dec>();
  for (const accountId of new Set(accountLines.map((l) => l.accountId!))) {
    for (const tx of txs) {
      const e = scopeEffect(tx, new Set([accountId]), { baseCurrency });
      if (!e) continue;
      for (const c of e.components) {
        // Opening balances are starting capital, not money saved this month.
        if (c.flowClass !== 'EXTERNAL' || c.bucket === 'OPENING') continue;
        const converted = toBase(c.amount, c.currency, c.amountBase, tx.occurredAt);
        if (converted.value === null) {
          unconvertible.set(`account:${accountId}`, mergeQuality(unconvertible.get(`account:${accountId}`), converted.quality));
          continue;
        }
        const v = converted.value;
        if (v.greaterThan(0)) add(grossIn, accountId, v);
        else add(grossOut, accountId, v.negated());
      }
    }
  }
  for (const l of accountLines) {
    const inflow = grossIn.get(l.accountId!) ?? ZERO;
    const outflow = grossOut.get(l.accountId!) ?? ZERO;
    let v: Dec;
    if (l.kind === 'SAVINGS') v = hasTransferIn.has(l.accountId!) ? inflow : inflow.minus(outflow);
    else v = hasSavings.has(l.accountId!) ? outflow : outflow.minus(inflow);
    ledgerByLine.set(l.id, v);
  }

  // ---- manual actuals ---------------------------------------------------------------------------
  const manualByLine = new Map<string, Dec>();
  for (const m of input.manualActuals ?? []) {
    const line = input.plan.find(
      (l) => l.kind === m.kind && ((m.categoryId && l.categoryId === m.categoryId) || (m.accountId && l.accountId === m.accountId)),
    );
    if (line) add(manualByLine, line.id, m.amount);
    else quality = mergeQuality(quality, qualityIssue('MANUAL_ACTUAL_UNMATCHED', 'ESTIMATED', `A manual ${m.kind.toLowerCase()} figure has no matching plan line in ${month}.`));
  }

  // ---- expected recurring (unconfirmed) -------------------------------------------------------------
  const expectedByLine = new Map<string, Dec>();
  for (const f of input.forecast ?? []) {
    if (f.date < first || f.date > last || (f.status !== 'DUE' && f.status !== 'UPCOMING')) continue;
    const line =
      f.kind === 'TRANSFER'
        ? input.plan.find((l) => l.kind === 'SAVINGS' && l.accountId === f.toAccountId)
        : f.categoryId
          ? resolvePlanLine(f.categoryId)
          : undefined;
    if (line) add(expectedByLine, line.id, f.currency === baseCurrency ? f.amount : (input.fx.convert(f.amount, f.currency, baseCurrency, f.date).value ?? ZERO));
  }

  // ---- assemble ------------------------------------------------------------------------------------
  const lineResult = (l: BudgetPlanLine): BudgetLineResult => {
    const ledger = ledgerByLine.get(l.id);
    const manual = manualByLine.get(l.id);
    const ledgerCounts = coverage !== 'MANUAL_ONLY' && period !== 'FUTURE';
    let actual: Valued<Dec>;
    let source: BudgetLineResult['source'];
    if (ledgerCounts && manual !== undefined) {
      actual = { value: (ledger ?? ZERO).plus(manual), quality: qualityIssue('LEDGER_AND_MANUAL', 'ESTIMATED', `${l.label}: ledger and manual figures are added — check for double counting.`) };
      source = 'LEDGER+MANUAL';
    } else if (ledgerCounts) {
      actual = { value: ledger ?? ZERO, quality: coverage === 'PARTIAL' ? qualityIssue('PARTIAL_LEDGER_MONTH', 'ESTIMATED', `${l.label}: month only partly tracked.`) : OK };
      source = 'LEDGER';
    } else if (manual !== undefined) {
      actual = { value: manual, quality: OK };
      source = 'MANUAL';
    } else {
      actual = {
        value: null,
        quality: qualityIssue(period === 'FUTURE' ? 'MONTH_NOT_STARTED' : 'NOT_RECORDED', 'MISSING', `${l.label}: ${period === 'FUTURE' ? 'month not started' : 'no figure recorded'}.`),
      };
      source = 'NONE';
    }
    // Amounts without an exchange rate make the line unknown — never a silent zero.
    const fxKey = l.kind === 'SAVINGS' || l.kind === 'TRANSFER_IN' ? `account:${l.accountId}` : l.id;
    const fxProblem = unconvertible.get(fxKey);
    if (fxProblem && ledgerCounts) {
      actual = { value: null, quality: mergeQuality(fxProblem, qualityIssue('LINE_FX_MISSING', 'MISSING', `${l.label}: some amounts have no exchange rate to ${baseCurrency}.`)) };
    }
    const v = actual.value;
    let status: LineStatus;
    if (v === null) status = 'NO_DATA';
    else if (l.planned.isZero()) status = v.isZero() ? 'ON_TRACK' : 'NO_PLAN';
    else if (l.kind === 'EXPENSE') status = v.greaterThan(l.planned) ? 'OVER' : 'ON_TRACK';
    // Income / savings / transfers: falling short only counts once the month is over.
    else status = v.lessThan(l.planned) && period === 'PAST' ? 'UNDER' : 'ON_TRACK';
    return {
      line: l,
      planned: l.planned,
      actual,
      source,
      variance: v === null ? null : v.minus(l.planned),
      progress: v === null ? null : safeDiv(v, l.planned),
      status,
      expectedRecurring: expectedByLine.get(l.id) ?? ZERO,
    };
  };

  const section = (kind: BudgetLineKind): BudgetSection => {
    const lines = input.plan.filter((l) => l.kind === kind).map(lineResult);
    const known = lines.filter((r) => r.actual.value !== null);
    const actual: Valued<Dec> =
      lines.length === 0
        ? { value: ZERO, quality: OK }
        : known.length === 0
          ? { value: null, quality: mergeQuality(...lines.map((r) => r.actual.quality)) }
          : {
              value: known.reduce((a, r) => a.plus(r.actual.value!), ZERO),
              quality:
                known.length < lines.length
                  ? mergeQuality(...known.map((r) => r.actual.quality), qualityIssue('PARTIAL_SECTION', 'ESTIMATED', `${lines.length - known.length} ${kind.toLowerCase()} line(s) have no figure.`))
                  : mergeQuality(...known.map((r) => r.actual.quality)),
            };
    return { lines, planned: lines.reduce((a, r) => a.plus(r.planned), ZERO), actual };
  };

  const income = section('INCOME');
  const expenses = section('EXPENSE');
  const savings = section('SAVINGS');
  const transfersIn = section('TRANSFER_IN');
  const unplannedList = [...unplanned.values()].filter((u) => !u.actual.isZero());
  if (unplannedList.length > 0 && coverage !== 'MANUAL_ONLY') {
    // unplanned spending/income belongs in the totals
    const extraExpense = unplannedList.filter((u) => u.side === 'EXPENSE').reduce((a, u) => a.plus(u.actual), ZERO);
    const extraIncome = unplannedList.filter((u) => u.side === 'INCOME').reduce((a, u) => a.plus(u.actual), ZERO);
    if (expenses.actual.value !== null) expenses.actual = { ...expenses.actual, value: expenses.actual.value.plus(extraExpense) };
    if (income.actual.value !== null) income.actual = { ...income.actual, value: income.actual.value.plus(extraIncome) };
  }
  for (const [key, q] of unconvertible) {
    if (key.endsWith(':EXPENSE') && expenses.actual.value !== null) {
      expenses.actual = { value: null, quality: mergeQuality(expenses.actual.quality, q, qualityIssue('UNPLANNED_FX_MISSING', 'MISSING', 'Some unplanned spending has no exchange rate: total expenses are unknown.')) };
    } else if (key.endsWith(':INCOME') && income.actual.value !== null) {
      income.actual = { value: null, quality: mergeQuality(income.actual.quality, q, qualityIssue('UNPLANNED_FX_MISSING', 'MISSING', 'Some unplanned income has no exchange rate: total income is unknown.')) };
    } else if (key === 'investment-income') {
      quality = mergeQuality(quality, qualityIssue('INVESTMENT_INCOME_PARTIAL', 'ESTIMATED', 'Investment income excludes amounts without an exchange rate.'));
    }
  }

  const plannedRemaining = income.planned.plus(transfersIn.planned).minus(savings.planned).minus(expenses.planned);
  const parts = [income.actual, transfersIn.actual, savings.actual, expenses.actual];
  const remainingActual: Valued<Dec> = parts.some((p) => p.value === null)
    ? { value: null, quality: mergeQuality(...parts.map((p) => p.quality), qualityIssue('REMAINING_INCOMPLETE', 'MISSING', 'Remaining cannot be computed: some sections have no recorded figures.')) }
    : {
        value: income.actual.value!.plus(transfersIn.actual.value!).minus(savings.actual.value!).minus(expenses.actual.value!),
        quality: mergeQuality(...parts.map((p) => p.quality)),
      };
  const rate = (inc: Dec | null, exp: Dec | null): Dec | null => (inc === null || exp === null || !inc.greaterThan(0) ? null : inc.minus(exp).div(inc));
  const savingsRateActual: Valued<Dec> =
    income.actual.value === null || expenses.actual.value === null
      ? { value: null, quality: mergeQuality(income.actual.quality, expenses.actual.quality) }
      : { value: rate(income.actual.value, expenses.actual.value), quality: mergeQuality(income.actual.quality, expenses.actual.quality) };
  if (plannedRemaining.lessThan(0)) {
    quality = mergeQuality(quality, qualityIssue('PLAN_OVER_ALLOCATED', 'OK', `The plan allocates ${plannedRemaining.negated().toFixed(2)} ${baseCurrency} more than planned income.`));
  }

  return {
    month,
    period,
    coverage,
    income,
    expenses,
    savings,
    transfersIn,
    unplanned: unplannedList,
    investmentIncome,
    unallocatedPlan: plannedRemaining,
    remaining: { planned: plannedRemaining, actual: remainingActual },
    savingsRate: { planned: rate(income.planned, expenses.planned), actual: savingsRateActual },
    quality,
  };
}
