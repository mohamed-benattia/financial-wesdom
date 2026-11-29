import { createHash } from 'node:crypto';
import { type Dec, dec, isLocalDate } from '@fcc/engine';
import ExcelJS from 'exceljs';

/**
 * Importer for the "Budget_Objectifs" workbook family (monthly plan vs actual sheets,
 * goals sheets, recurring cost breakdown). It extracts DATA (typed values and cached
 * formula results) — formulas are never imported as transactions; totals are only used
 * to cross-check what was parsed. Every inconsistency becomes an explicit issue.
 */

export type IssueSeverity = 'error' | 'warning' | 'info';
export interface ImportIssue {
  code: string;
  severity: IssueSeverity;
  message: string;
  sheet?: string;
  cell?: string;
}

export interface ParsedLine {
  label: string;
  /** Normalised key used for category/account mapping. */
  key: string;
  planned: string | null;
  actual: string | null;
  details: Array<{ text: string; amount: string | null }>;
  cell: string;
}

export interface ParsedMonth {
  sheet: string;
  month: string;
  income: ParsedLine[];
  savings: ParsedLine[];
  expenses: ParsedLine[];
  /** Any non-zero actual recorded in the sheet. */
  hasActuals: boolean;
  /** Some actuals present but others zero/empty (month in progress or partially entered). */
  partial: boolean;
  review: Record<string, string> | null;
}

export interface ParsedGoal {
  source: 'LONG_TERM_SHEET' | 'MARRIAGE_SHEET';
  name: string;
  target: string | null;
  current: string | null;
  deadline: string | null;
  deadlineRaw: string | null;
  monthlyTarget: string | null;
}

export interface ParsedSupport {
  label: string;
  key: string;
  current: string | null;
  target: string | null;
  deadline: string | null;
  monthlyTarget: string | null;
}

export interface WorkbookAnalysis {
  filename: string;
  fileSha256: string;
  modifiedAt: string | null;
  months: ParsedMonth[];
  goals: ParsedGoal[];
  supports: ParsedSupport[];
  recurring: Array<{ group: string; label: string; amount: string }>;
  labels: { income: string[]; savings: string[]; expenses: string[] };
  issues: ImportIssue[];
}

const MONTHS: Record<string, string> = { jan: '01', fev: '02', mar: '03', avr: '04', mai: '05', juin: '06', juil: '07', aout: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object' && 'richText' in v) return v.richText.map((r) => r.text).join('');
  if (typeof v === 'object' && 'result' in v) return cellText(v.result as ExcelJS.CellValue);
  if (typeof v === 'object' && 'text' in v) return String((v as { text: unknown }).text);
  return '';
}

/** Numeric value of a cell: literal number or cached formula result; null when empty/non-numeric. */
function cellNumber(v: ExcelJS.CellValue): Dec | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? dec(String(v)) : null;
  if (typeof v === 'object' && v !== null && 'result' in v) {
    const r = (v as { result: unknown }).result;
    return typeof r === 'number' && Number.isFinite(r) ? dec(String(r)) : null;
  }
  if (typeof v === 'string' && /^-?\d+([.,]\d+)?$/.test(v.trim())) return dec(v.trim().replace(',', '.'));
  return null;
}

const isFormula = (v: ExcelJS.CellValue): boolean => typeof v === 'object' && v !== null && ('formula' in v || 'sharedFormula' in v);

function dateValue(v: ExcelJS.CellValue): { date: string | null; raw: string | null } {
  if (v instanceof Date) return { date: v.toISOString().slice(0, 10), raw: null };
  const text = cellText(v).trim();
  if (!text) return { date: null, raw: null };
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (m) {
    const iso = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
    return { date: isLocalDate(iso) ? iso : null, raw: text };
  }
  return { date: isLocalDate(text.slice(0, 10)) ? text.slice(0, 10) : null, raw: text };
}

const s = (d: Dec | null) => (d === null ? null : d.toFixed());

export async function analyzeWorkbook(buffer: ArrayBuffer | Uint8Array, filename: string): Promise<WorkbookAnalysis> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const issues: ImportIssue[] = [];
  const months: ParsedMonth[] = [];

  for (const ws of wb.worksheets) {
    const m = /^([A-Za-zéûÉÛ]+)-(\d{2})$/.exec(ws.name.trim());
    const monthNum = m ? MONTHS[normalize(m[1]!).replace(/ /g, '')] : undefined;
    if (!m || !monthNum) continue;
    months.push(parseMonthSheet(ws, `20${m[2]}-${monthNum}`, issues));
  }
  months.sort((a, b) => (a.month < b.month ? -1 : 1));

  checkSummarySheet(wb, issues);
  const { goals, supports } = parseGoalSheets(wb, issues);
  const recurring = parseRecurringSheet(wb);

  // Category drift across months (W9)
  const labels = { income: new Set<string>(), savings: new Set<string>(), expenses: new Set<string>() };
  for (const mo of months) {
    mo.income.forEach((l) => labels.income.add(l.label));
    mo.savings.forEach((l) => labels.savings.add(l.label));
    mo.expenses.forEach((l) => labels.expenses.add(l.label));
  }
  const synonyms = [...labels.expenses].filter((l) => ['sorties loisirs', 'restaurants loisirs'].includes(normalize(l)));
  if (synonyms.length > 1) issues.push({ code: 'CATEGORY_SYNONYMS', severity: 'info', message: `Labels used for the same category across months: ${synonyms.join(' / ')} — they are merged into one category.` });
  const autres = [...labels.expenses].filter((l) => normalize(l).startsWith('autres'));
  if (autres.length > 1) issues.push({ code: 'CATEGORY_SYNONYMS', severity: 'info', message: `Several "other" expense labels (${autres.join(' / ')}) are merged into one "Autres" category.` });

  // Double counting between goals and account balances (W13)
  for (const g of goals) {
    const match = supports.find((sp) => sp.current !== null && g.current !== null && sp.current === g.current && sp.current !== '0');
    if (match) {
      issues.push({ code: 'GOAL_EQUALS_ACCOUNT', severity: 'warning', message: `Goal "${g.name}" shows ${g.current} — exactly the balance of "${match.label}". The same money would be counted twice; in the app, link the goal to that account instead (allocation).` });
    }
  }

  return {
    filename,
    fileSha256: sha,
    modifiedAt: wb.modified ? new Date(wb.modified).toISOString() : null,
    months,
    goals,
    supports,
    recurring,
    labels: { income: [...labels.income], savings: [...labels.savings], expenses: [...labels.expenses] },
    issues,
  };
}

function parseMonthSheet(ws: ExcelJS.Worksheet, month: string, issues: ImportIssue[]): ParsedMonth {
  const rows: Array<{ row: number; a: string }> = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => rows.push({ row: n, a: cellText(row.getCell(1).value) }));
  // A real section title is followed by its column header row ("Source | Prévu (€) | …");
  // this skips look-alike labels such as the small "Revenus / Objectifs / Dépenses" progress block.
  const find = (re: RegExp) =>
    rows.find((r) => re.test(normalize(r.a)) && (/^bilan/.test(normalize(r.a)) || normalize(cellText(ws.getRow(r.row + 1).getCell(2).value)).startsWith('prevu')))?.row;
  const sections = {
    income: find(/^revenus$/),
    savings: find(/^objectifs mensuels$/),
    expenses: find(/^depenses$/),
    review: find(/^bilan notes$/),
  };

  const readSection = (start: number | undefined, name: 'income' | 'savings' | 'expenses'): ParsedLine[] => {
    if (!start) {
      issues.push({ code: 'SECTION_MISSING', severity: 'error', sheet: ws.name, message: `Section ${name} not found` });
      return [];
    }
    const out: ParsedLine[] = [];
    // header row (Source / Prévu / …) follows the section title
    for (let r = start + 2; r < start + 40; r++) {
      const row = ws.getRow(r);
      const raw = cellText(row.getCell(1).value);
      if (!raw.trim()) continue;
      if (/^total/.test(normalize(raw))) {
        const totalPlanned = cellNumber(row.getCell(2).value);
        const totalActual = cellNumber(row.getCell(4).value);
        const sumP = out.reduce((a, l) => a.plus(l.planned ?? '0'), dec(0));
        const sumA = out.reduce((a, l) => a.plus(l.actual ?? '0'), dec(0));
        if (totalPlanned && !totalPlanned.equals(sumP)) issues.push({ code: 'TOTAL_MISMATCH', severity: 'warning', sheet: ws.name, cell: `B${r}`, message: `${ws.name} ${name}: planned lines add up to ${sumP.toFixed()} but the total shows ${totalPlanned.toFixed()}` });
        if (totalActual && !totalActual.equals(sumA)) issues.push({ code: 'TOTAL_MISMATCH', severity: 'warning', sheet: ws.name, cell: `D${r}`, message: `${ws.name} ${name}: actual lines add up to ${sumA.toFixed()} but the total shows ${totalActual.toFixed()}` });
        break;
      }
      const [first, ...rest] = raw.split(/\r?\n/);
      const details = rest
        .map((t) => t.replace(/^\s*-\s*/, '').trim())
        .filter(Boolean)
        .map((text) => {
          const amount = /(\d+(?:[.,]\d+)?)\s*(?:e|€|eur)\b/i.exec(text);
          return { text, amount: amount ? amount[1]!.replace(',', '.') : null };
        });
      const planned = cellNumber(row.getCell(2).value);
      const actual = cellNumber(row.getCell(4).value);
      const line: ParsedLine = { label: first!.trim(), key: normalize(first!), planned: s(planned), actual: s(actual), details, cell: `A${r}` };
      if (details.length && actual) {
        const detailSum = details.reduce((a, d) => (d.amount ? a.plus(d.amount) : a), dec(0));
        if (!detailSum.equals(actual)) {
          issues.push({ code: 'DETAIL_MISMATCH', severity: 'warning', sheet: ws.name, cell: `D${r}`, message: `${ws.name} "${line.label}": the listed items add up to ${detailSum.toFixed()} but ${actual.toFixed()} was recorded (${actual.minus(detailSum).toFixed()} unexplained).` });
        }
      }
      if (name === 'income' && line.key === 'trading') {
        issues.push({ code: 'TRADING_AS_INCOME', severity: 'warning', sheet: ws.name, cell: line.cell, message: `${ws.name}: "Trading" is listed as income. A withdrawal from a trading account is your own capital moving, not income — it is imported as "capital moved in".` });
      }
      out.push(line);
    }
    return out;
  };

  const income = readSection(sections.income, 'income');
  const savings = readSection(sections.savings, 'savings');
  const expenses = readSection(sections.expenses, 'expenses');
  const all = [...income, ...savings, ...expenses];
  const recorded = all.filter((l) => l.actual !== null && !dec(l.actual).isZero());
  const hasActuals = recorded.length > 0;
  const partial = hasActuals && recorded.length < all.filter((l) => l.planned !== null && !dec(l.planned).isZero()).length;
  if (!hasActuals) {
    issues.push({ code: 'NO_ACTUALS', severity: 'info', sheet: ws.name, message: `${ws.name}: every actual is 0 or empty — treated as "not recorded" (not as zero).` });
  } else if (partial) {
    issues.push({ code: 'PARTIAL_ACTUALS', severity: 'info', sheet: ws.name, message: `${ws.name}: only some actuals are filled in — zero/empty ones are treated as "not recorded".` });
  }
  const plan = (list: ParsedLine[]) => list.reduce((a, l) => a.plus(l.planned ?? '0'), dec(0));
  const remaining = plan(income).minus(plan(savings)).minus(plan(expenses));
  if (remaining.lessThan(0)) issues.push({ code: 'PLAN_OVER_ALLOCATED', severity: 'warning', sheet: ws.name, message: `${ws.name}: the plan allocates ${remaining.negated().toFixed()} € more than planned income.` });

  // review notes (BILAN / NOTES) — prompts in column A, answers in B
  let review: Record<string, string> | null = null;
  if (sections.review) {
    for (let r = sections.review + 1; r < sections.review + 8; r++) {
      const label = cellText(ws.getRow(r).getCell(1).value);
      const answer = cellText(ws.getRow(r).getCell(2).value).trim();
      if (label && answer) review = { ...(review ?? {}), [normalize(label)]: answer };
    }
  }
  return { sheet: ws.name, month, income, savings, expenses, hasActuals, partial, review };
}

/** The 10-month summary sheet: detect references that point at the wrong cells (workbook issue W1). */
function checkSummarySheet(wb: ExcelJS.Workbook, issues: ImportIssue[]): void {
  const ws = wb.worksheets.find((w) => normalize(w.name) === 'objectifs');
  if (!ws) return;
  ws.eachRow((row, n) => {
    const label = normalize(cellText(row.getCell(1).value));
    if (!['livret a', 'peg', 'pea', 'trading'].includes(label)) return;
    for (let c = 5; c <= 14; c++) {
      const v = row.getCell(c).value;
      if (!isFormula(v)) continue;
      const formula = String((v as { formula?: string }).formula ?? '');
      const ref = /!\$?F\$?1[0-4]\b/.exec(formula);
      if (ref) {
        issues.push({ code: 'SUMMARY_WRONG_REFERENCE', severity: 'error', sheet: ws.name, cell: row.getCell(c).address, message: `The summary row "${cellText(row.getCell(1).value)}" reads ${formula} — an income "% réalisé" cell, not the savings amount. The workbook's 10-month savings totals are therefore wrong; the app recomputes them from the monthly sheets.` });
        return; // one issue per row is enough
      }
    }
    void n;
  });
}

function parseGoalSheets(wb: ExcelJS.Workbook, issues: ImportIssue[]): { goals: ParsedGoal[]; supports: ParsedSupport[] } {
  const goals: ParsedGoal[] = [];
  const supports: ParsedSupport[] = [];
  for (const ws of wb.worksheets) {
    const n = normalize(ws.name);
    const source = n === 'objectifs long terme' ? 'LONG_TERM_SHEET' : n === 'marriage' || n === 'mariage' ? 'MARRIAGE_SHEET' : null;
    if (!source) continue;
    let mode: 'goals' | 'supports' | null = null;
    let swapped = false; // supports table: B = current, C = target
    ws.eachRow((row, r) => {
      const a = normalize(cellText(row.getCell(1).value));
      if (a === 'objectif') {
        mode = 'goals';
        return;
      }
      if (a === 'support') {
        mode = 'supports';
        swapped = normalize(cellText(row.getCell(2).value)).startsWith('etat');
        return;
      }
      if (!mode || !a || a.startsWith('total') || a.startsWith('etat actuel') || a === 'reste') return;
      const label = cellText(row.getCell(1).value).trim();
      const b = cellNumber(row.getCell(2).value);
      const c = cellNumber(row.getCell(3).value);
      const deadline = dateValue(row.getCell(5).value);
      const monthly = cellNumber(row.getCell(7).value);
      if (deadline.raw && !deadline.date) {
        issues.push({ code: 'INVALID_DATE', severity: 'error', sheet: ws.name, cell: row.getCell(5).address, message: `"${label}": deadline "${deadline.raw}" is not a valid date — left empty, please set it.` });
      }
      if (mode === 'goals') {
        const target = b;
        if (target !== null && target.isZero()) issues.push({ code: 'GOAL_TARGET_ZERO', severity: 'warning', sheet: ws.name, cell: row.getCell(2).address, message: `Goal "${label}" has a target of 0 — imported without a target.` });
        const staleCells = [8, 9, 10].filter((col) => {
          const v = row.getCell(col).value;
          return v !== null && v !== undefined && v !== '' && !isFormula(v);
        });
        if (staleCells.length && source === 'MARRIAGE_SHEET') {
          issues.push({ code: 'HARDCODED_PROGRESS', severity: 'warning', sheet: ws.name, cell: `H${r}`, message: `"${label}": progress/pace cells are typed numbers, not formulas — they are stale. The app recomputes them.` });
        }
        goals.push({ source, name: label, target: target && !target.isZero() ? target.toFixed() : null, current: s(c), deadline: deadline.date, deadlineRaw: deadline.raw, monthlyTarget: monthly && !monthly.isZero() ? monthly.toFixed() : null });
      } else {
        supports.push({
          label,
          key: normalize(label),
          current: s(swapped ? b : c),
          target: s(swapped ? c : b),
          deadline: deadline.date,
          monthlyTarget: monthly && !monthly.isZero() ? monthly.toFixed() : null,
        });
      }
    });
  }
  const sources = new Set(goals.map((g) => g.source));
  if (sources.size > 1) {
    const lt = goals.filter((g) => g.source === 'LONG_TERM_SHEET' && /mariage/.test(normalize(g.name)));
    const mg = goals.filter((g) => g.source === 'MARRIAGE_SHEET' && /mariage/.test(normalize(g.name)));
    if (lt[0] && mg[0] && (lt[0].target !== mg[0].target || lt[0].current !== mg[0].current)) {
      issues.push({ code: 'CONFLICTING_GOALS', severity: 'warning', message: `Two different wedding plans: ${lt[0].target} € (current ${lt[0].current}) in "Objectifs long terme" vs ${mg[0].target} € (current ${mg[0].current}) in "Marriage". Choose which one to import.` });
    }
  }
  return { goals, supports };
}

function parseRecurringSheet(wb: ExcelJS.Workbook): Array<{ group: string; label: string; amount: string }> {
  const ws = wb.worksheets.find((w) => normalize(w.name) === 'depenses');
  if (!ws) return [];
  const out: Array<{ group: string; label: string; amount: string }> = [];
  const groups = [
    { labelCol: 1, amountCol: 2 },
    { labelCol: 4, amountCol: 5 },
  ];
  for (const g of groups) {
    const groupName = cellText(ws.getRow(1).getCell(g.labelCol).value).trim();
    for (let r = 2; r <= ws.rowCount; r++) {
      const label = cellText(ws.getRow(r).getCell(g.labelCol).value).trim();
      const amount = cellNumber(ws.getRow(r).getCell(g.amountCol).value);
      if (label && amount && amount.greaterThan(0)) out.push({ group: groupName, label: label.replace('Electiricté', 'Électricité'), amount: amount.toFixed() });
    }
  }
  return out;
}
