import 'server-only';
import { zonedParts } from '@fcc/engine';
import ExcelJS from 'exceljs';
import type { ReportDTO } from '../queries/report';
import type { TxRowDTO } from '../queries/transactions';
import { toCsv } from './csv';

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (iso: string, tz: string) => {
  const p = zonedParts(new Date(iso), tz);
  return `${p.date} ${pad(p.hour)}:${pad(p.minute)}`;
};

const CHANGE_ITEMS: Array<[keyof ReportDTO['change'], string]> = [
  ['income', 'Income'],
  ['expenses', 'Expenses'],
  ['externalTransfers', 'Transfers & opening balances'],
  ['tradingRealized', 'Trading (realised)'],
  ['investmentIncomeAndCosts', 'Dividends, interest & fees'],
  ['marketAndValuation', 'Market & valuation'],
  ['thirdParty', 'Bonus money'],
  ['unexplained', 'Unexplained adjustments'],
];

const valueOf = (x: unknown): string | null => (typeof x === 'string' ? x : x && typeof x === 'object' && 'value' in x ? ((x as { value: string | null }).value ?? null) : null);
const catLabel = (c: { name: string; parent: string | null }) => (c.parent ? `${c.parent} › ${c.name}` : c.name);

/** One flat table: section, item, amount, planned, variance, note. Amounts are exact decimals (dot separator). */
export function summaryRows(r: ReportDTO): Array<Array<string | null>> {
  const rows: Array<Array<string | null>> = [];
  const push = (section: string, item: string, amount: string | null, planned: string | null = null, variance: string | null = null, note: string | null = null) => rows.push([section, item, amount, planned, variance, note]);
  push('Net worth', 'Start', r.change.start.value, null, null, r.change.start.quality.status === 'OK' ? null : r.change.start.quality.status);
  push('Net worth', 'End', r.change.end.value, null, null, r.change.end.quality.status === 'OK' ? null : r.change.end.quality.status);
  push('Net worth', 'Change', r.change.change.value);
  for (const [k, label] of CHANGE_ITEMS) push('What changed', label, valueOf(r.change[k]));
  push('Totals', 'Income', r.totals.income);
  push('Totals', 'Expenses', r.totals.expenses);
  push('Totals', 'Saved', r.totals.saved);
  push('Totals', 'Savings rate', r.totals.savingsRate, null, null, r.totals.fromMonthlyFigures.length ? `monthly figures used for ${r.totals.fromMonthlyFigures.join(', ')}` : null);
  for (const c of r.income) push('Income by category', catLabel(c), c.amount);
  for (const c of r.expenses) push('Expenses by category', catLabel(c), c.amount);
  for (const l of r.budget.lines) push(`Budget — ${l.section}`, l.label, l.actual, l.planned, l.variance);
  push('Trading', 'Realised result (ledger)', r.trading.realized);
  if (r.trading.stats) {
    push('Trading', 'Closed trades', String(r.trading.stats.count));
    push('Trading', 'Win rate', r.trading.stats.winRate);
    push('Trading', 'Profit factor', r.trading.stats.profitFactor);
    push('Trading', 'Expectancy per trade', r.trading.stats.expectancy);
  }
  push('Investments', 'Value at start', r.investments.start.value);
  push('Investments', 'Value at end', r.investments.end.value);
  push('Investments', 'Net contributions', r.investments.contributions);
  push('Investments', 'Dividends, interest & fees', r.investments.incomeAndCosts);
  push('Investments', 'Realised gains', r.investments.realized.value);
  for (const a of r.accounts) push('Accounts (end of period)', a.name, a.end.value, null, null, a.end.quality.status === 'OK' ? null : a.end.quality.status);
  for (const i of r.issues) push('Data quality', i.status, null, null, null, i.message);
  return rows;
}

export function summaryCsv(r: ReportDTO): string {
  return toCsv(['section', 'item', 'amount', 'planned', 'variance', 'note'], summaryRows(r));
}

export function transactionsCsv(rows: TxRowDTO[], tz: string): string {
  return toCsv(
    ['date', 'type', 'description', 'payee', 'accounts', 'category', 'amount', 'currency', 'broker_credit_only', 'status', 'source', 'notes', 'id'],
    rows.map((t) => [stamp(t.occurredAt, tz), t.type, t.description, t.payee, t.accountLabel, t.categoryLabel, t.amount, t.currency, t.isCredit ? 'yes' : '', t.status, t.source, t.notes, t.id]),
  );
}

/**
 * Excel workbook. Excel stores numbers as binary floating point, so amounts are written as
 * numbers rounded to the cent for display — the exact values remain in the app and the CSV.
 */
export async function reportXlsx(r: ReportDTO, transactions: TxRowDTO[], o: { tz: string; currency: string; generatedAt: Date }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Financial Command Center';
  wb.created = o.generatedAt;
  const money = `#,##0.00 "${o.currency}"`;
  const num = (x: string | null | undefined) => (x == null ? null : Number(x));
  const sheet = (name: string, columns: Array<{ header: string; key: string; width: number; money?: boolean; pct?: boolean }>) => {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = columns.map((c) => ({ header: c.header, key: c.key, width: c.width, ...(c.money ? { style: { numFmt: money } } : c.pct ? { style: { numFmt: '0.0%' } } : {}) }));
    ws.getRow(1).font = { bold: true };
    return ws;
  };

  const s = sheet('Summary', [
    { header: 'Section', key: 'section', width: 28 },
    { header: 'Item', key: 'item', width: 40 },
    { header: 'Amount', key: 'amount', width: 18, money: true },
    { header: 'Planned', key: 'planned', width: 16, money: true },
    { header: 'Variance', key: 'variance', width: 16, money: true },
    { header: 'Note', key: 'note', width: 60 },
  ]);
  s.addRow({ section: 'Report', item: `${r.period.label}${r.period.partial ? ' (in progress)' : ''}`, note: `Generated ${stamp(o.generatedAt.toISOString(), o.tz)}` });
  for (const [section, item, amount, planned, variance, note] of summaryRows(r)) {
    const isRate = item === 'Savings rate' || item === 'Win rate' || item === 'Profit factor' || item === 'Closed trades';
    const row = s.addRow({ section, item, amount: isRate ? null : num(amount), planned: num(planned), variance: num(variance), note: isRate ? [amount === null ? '—' : item === 'Savings rate' || item === 'Win rate' ? `${(Number(amount) * 100).toFixed(1)} %` : amount, note].filter(Boolean).join(' · ') : note });
    if (section === 'Net worth') row.font = { bold: true };
  }

  const cat = sheet('Categories', [
    { header: 'Type', key: 'type', width: 12 },
    { header: 'Group', key: 'parent', width: 24 },
    { header: 'Category', key: 'name', width: 30 },
    { header: 'Amount', key: 'amount', width: 16, money: true },
  ]);
  for (const c of r.income) cat.addRow({ type: 'Income', parent: c.parent, name: c.name, amount: num(c.amount) });
  for (const c of r.expenses) cat.addRow({ type: 'Expense', parent: c.parent, name: c.name, amount: num(c.amount) });

  const b = sheet('Budget', [
    { header: 'Section', key: 'section', width: 22 },
    { header: 'Line', key: 'label', width: 34 },
    { header: 'Planned', key: 'planned', width: 16, money: true },
    { header: 'Actual', key: 'actual', width: 16, money: true },
    { header: 'Actual − planned', key: 'variance', width: 18, money: true },
  ]);
  for (const l of r.budget.lines) b.addRow({ ...l, planned: num(l.planned), actual: num(l.actual), variance: num(l.variance) });

  const a = sheet('Accounts', [
    { header: 'Account', key: 'name', width: 30 },
    { header: 'Class', key: 'cls', width: 16 },
    { header: 'Start of period', key: 'start', width: 18, money: true },
    { header: 'End of period', key: 'end', width: 18, money: true },
    { header: 'Quality', key: 'q', width: 12 },
  ]);
  for (const x of r.accounts) a.addRow({ name: x.name, cls: x.reportingClass, start: num(x.start.value), end: num(x.end.value), q: x.end.quality.status === 'OK' ? '' : x.end.quality.status });

  const t = sheet('Transactions', [
    { header: 'Date', key: 'date', width: 18 },
    { header: 'Type', key: 'type', width: 18 },
    { header: 'Description', key: 'description', width: 36 },
    { header: 'Accounts', key: 'accounts', width: 30 },
    { header: 'Category', key: 'category', width: 26 },
    { header: 'Amount', key: 'amount', width: 14 },
    { header: 'Currency', key: 'currency', width: 9 },
    { header: 'Status', key: 'status', width: 10 },
    { header: 'Id', key: 'id', width: 38 },
  ]);
  for (const x of transactions) {
    const row = t.addRow({ date: stamp(x.occurredAt, o.tz), type: x.type, description: x.description ?? x.payee ?? '', accounts: x.accountLabel, category: x.categoryLabel ?? '', amount: num(x.amount), currency: x.currency, status: x.status, id: x.id });
    row.getCell('amount').numFmt = '#,##0.00';
  }

  const obs = sheet('Observations', [
    { header: 'Month', key: 'month', width: 10 },
    { header: 'What went well', key: 'wentWell', width: 40 },
    { header: 'Over budget', key: 'overBudget', width: 30 },
    { header: 'Why', key: 'why', width: 30 },
    { header: 'Next actions', key: 'nextActions', width: 40 },
    { header: 'Trading review', key: 'tradingReview', width: 40 },
    { header: 'Mood (1–5)', key: 'mood', width: 10 },
  ]);
  for (const x of r.observations) obs.addRow(x);
  obs.getColumn('wentWell').alignment = { wrapText: true, vertical: 'top' };

  return Buffer.from(await wb.xlsx.writeBuffer());
}
