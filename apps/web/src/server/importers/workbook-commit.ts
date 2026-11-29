import { dec } from '@fcc/engine';
import { and, eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { accounts, budgetLines, budgetManualActuals, categories, goals, importBatches, recurringRules } from '../db/schema';
import { upsertBudgetLine, setManualActual } from '../services/budget';
import { type ServiceContext, ServiceError, audit, inTransaction } from '../services/context';
import { getSettings } from '../services/reference';
import { rollbackHoldingsImport } from './holdings-csv';
import { rollbackTradesImport } from './trades-csv';
import { type WorkbookAnalysis, analyzeWorkbook, normalize } from './workbook';

export interface WorkbookImportOptions {
  /** Workbook income/expense label key → category id ('skip' to ignore). */
  categoryMap: Record<string, string>;
  /** Workbook savings label key (and 'trading' income) → account id ('skip' to ignore). */
  accountMap: Record<string, string>;
  /** Months whose plan lines are imported. */
  months: string[];
  /** Import monthly actual figures (only for months before the ledger start date). */
  importActuals: boolean;
  goals: 'MARRIAGE_SHEET' | 'LONG_TERM_SHEET' | 'BOTH' | 'NONE';
  recurring: { accountId: string; dayOfMonth: number; items: Array<{ label: string; categoryId: string }> } | null;
}

/** Name-based suggestions, never final: the preview lets you change every mapping. */
export async function suggestMappings(db: DbOrTx, a: WorkbookAnalysis): Promise<{ categories: Record<string, string>; accounts: Record<string, string> }> {
  const cats = await db.select().from(categories);
  const accs = await db.select().from(accounts);
  const byName = new Map(cats.filter((c) => !c.systemKey && !c.archivedAt).map((c) => [normalize(c.name), c.id]));
  const synonyms: Record<string, string> = {
    charges: 'logement',
    'sorties loisirs': 'restaurants loisirs',
    'restaurants loisirs': 'restaurants loisirs',
    'autres depenses': 'autres',
    autres: 'autres',
  };
  const categoryMap: Record<string, string> = {};
  for (const label of [...a.labels.income, ...a.labels.expenses]) {
    const key = normalize(label);
    if (key === 'trading') continue;
    const target = byName.get(synonyms[key] ?? key);
    if (target) categoryMap[key] = target;
  }
  const accountMap: Record<string, string> = {};
  for (const label of [...a.labels.savings, 'Trading']) {
    const key = normalize(label);
    const match = accs.find((x) => !x.archivedAt && (normalize(x.name).includes(key) || (key === 'trading' && x.isTrading)));
    if (match) accountMap[key] = match.id;
  }
  return { categories: categoryMap, accounts: accountMap };
}

interface Aggregate {
  kind: 'INCOME' | 'EXPENSE' | 'SAVINGS' | 'TRANSFER_IN';
  targetId: string;
  label: string;
  planned: ReturnType<typeof dec>;
  actual: ReturnType<typeof dec> | null;
  notes: string[];
}

export async function commitWorkbook(ctx: ServiceContext, bytes: Uint8Array, filename: string, options: WorkbookImportOptions): Promise<{ batchId: string; counts: Record<string, number>; skipped: string[] }> {
  const a = await analyzeWorkbook(bytes, filename);
  const settings = await getSettings(ctx.db);
  const ledgerStartMonth = settings.ledgerStartDate?.slice(0, 7) ?? null;
  return inTransaction(ctx, async (c) => {
    const previous = await c.db.select().from(importBatches).where(and(eq(importBatches.fileSha256, a.fileSha256), eq(importBatches.status, 'COMMITTED')));
    const [batch] = await c.db
      .insert(importBatches)
      .values({ kind: 'EXCEL_BUDGET', filename, fileSha256: a.fileSha256, status: 'COMMITTED', issues: a.issues, createdAt: c.now, committedAt: c.now })
      .returning();
    const meta = { source: 'IMPORT', importBatchId: batch!.id };
    const counts = { planLines: 0, monthlyFigures: 0, goals: 0, recurring: 0 };
    const skipped: string[] = [];
    if (previous.length) skipped.push('This exact file was imported before: existing lines were updated, nothing was duplicated.');

    for (const m of a.months.filter((x) => options.months.includes(x.month))) {
      const agg = new Map<string, Aggregate>();
      const add = (kind: Aggregate['kind'], targetId: string | undefined, line: (typeof m.income)[number]) => {
        if (!targetId || targetId === 'skip') {
          if (line.planned && !dec(line.planned).isZero()) skipped.push(`${m.sheet} "${line.label}" (not mapped)`);
          return;
        }
        const k = `${kind}:${targetId}`;
        const cur = agg.get(k) ?? { kind, targetId, label: line.label, planned: dec(0), actual: null, notes: [] };
        cur.planned = cur.planned.plus(line.planned ?? '0');
        if (line.actual && !dec(line.actual).isZero()) cur.actual = (cur.actual ?? dec(0)).plus(line.actual);
        if (line.details.length) cur.notes.push(line.details.map((d) => d.text).join('; '));
        agg.set(k, cur);
      };
      for (const l of m.income) {
        if (l.key === 'trading') add('TRANSFER_IN', options.accountMap.trading, l);
        else add('INCOME', options.categoryMap[l.key], l);
      }
      for (const l of m.savings) add('SAVINGS', options.accountMap[l.key], l);
      for (const l of m.expenses) add('EXPENSE', options.categoryMap[l.key], l);

      const importActuals = options.importActuals && m.hasActuals && (ledgerStartMonth === null || m.month < ledgerStartMonth);
      if (options.importActuals && m.hasActuals && !importActuals) skipped.push(`${m.sheet}: monthly figures not imported — transaction tracking already covers this month.`);
      for (const g of agg.values()) {
        if (g.planned.isZero() && !(importActuals && g.actual)) continue; // never import zeros as data
        const byCategory = g.kind === 'INCOME' || g.kind === 'EXPENSE';
        await upsertBudgetLine(c, { month: m.month, kind: g.kind, label: g.label, ...(byCategory ? { categoryId: g.targetId } : { accountId: g.targetId }), planned: g.planned.toFixed(), notes: g.notes.join(' | ') || undefined }, meta);
        counts.planLines++;
        if (importActuals && g.actual) {
          await setManualActual(
            c,
            { month: m.month, kind: g.kind, ...(byCategory ? { categoryId: g.targetId } : { accountId: g.targetId }), amount: g.actual.toFixed(), note: `Imported from ${filename}${g.notes.length ? ` — ${g.notes.join(' | ')}` : ''}` },
            { ...meta, dedupeKey: `xlsx:${a.fileSha256.slice(0, 12)}:${m.month}:${g.kind}:${g.targetId}` },
          );
          counts.monthlyFigures++;
        }
      }
    }

    // Goals (targets & deadlines only; current amounts come from account allocations — never typed in)
    if (options.goals !== 'NONE') {
      const wanted = a.goals.filter((g) => options.goals === 'BOTH' || g.source === options.goals);
      const existing = new Set((await c.db.select({ name: goals.name }).from(goals)).map((g) => normalize(g.name)));
      let parentId: string | null = null;
      const marriage = wanted.filter((g) => g.source === 'MARRIAGE_SHEET');
      if (marriage.length > 1 && !existing.has('projet mariage')) {
        const [parent] = await c.db.insert(goals).values({ name: 'Projet mariage', currency: settings.baseCurrency, priority: 1, notes: `Imported from ${filename} (sheet Marriage)`, createdAt: c.now, updatedAt: c.now }).returning();
        parentId = parent!.id;
        counts.goals++;
      }
      for (const g of wanted) {
        const name = g.source === 'MARRIAGE_SHEET' && normalize(g.name) === 'mariage' ? 'Mariage (réception)' : g.name;
        if (existing.has(normalize(name))) {
          skipped.push(`Goal "${name}" already exists`);
          continue;
        }
        const notes = [
          `Imported from ${filename} (${g.source === 'MARRIAGE_SHEET' ? 'Marriage' : 'Objectifs long terme'})`,
          g.current ? `workbook "current" ${g.current} € — not imported: link the account(s) that hold this money` : null,
          g.deadlineRaw && !g.deadline ? `invalid deadline "${g.deadlineRaw}" — please set it` : null,
        ]
          .filter(Boolean)
          .join('. ');
        await c.db.insert(goals).values({
          name,
          parentId: g.source === 'MARRIAGE_SHEET' ? parentId : null,
          targetAmount: g.target,
          currency: settings.baseCurrency,
          targetDate: g.deadline,
          monthlyTarget: g.monthlyTarget,
          priority: 2,
          notes,
          createdAt: c.now,
          updatedAt: c.now,
        });
        existing.add(normalize(name));
        counts.goals++;
      }
    }

    // Recurring charges & subscriptions (forecast only until confirmed each month)
    if (options.recurring) {
      const [acc] = await c.db.select().from(accounts).where(eq(accounts.id, options.recurring.accountId));
      if (!acc) throw new ServiceError('NOT_FOUND', 'Account for recurring items not found');
      const existing = new Set((await c.db.select({ name: recurringRules.name }).from(recurringRules)).map((r) => normalize(r.name)));
      for (const item of options.recurring.items) {
        const source = a.recurring.find((r) => r.label === item.label);
        if (!source || existing.has(normalize(item.label))) continue;
        await c.db.insert(recurringRules).values({
          name: item.label,
          kind: 'EXPENSE',
          amount: source.amount,
          currency: acc.currency,
          accountId: acc.id,
          categoryId: item.categoryId,
          frequency: 'MONTHLY',
          interval: 1,
          dayOfMonth: options.recurring.dayOfMonth,
          startDate: `${a.months[0]?.month ?? new Date().toISOString().slice(0, 7)}-01`,
          notes: `Imported from ${filename} (Dépenses)`,
          createdAt: c.now,
          updatedAt: c.now,
        });
        counts.recurring++;
      }
    }

    await c.db.update(importBatches).set({ summary: { counts, skipped } }).where(eq(importBatches.id, batch!.id));
    await audit(c, 'import_batch', batch!.id, 'IMPORT', null, { filename, counts, skipped: skipped.length });
    return { batchId: batch!.id, counts, skipped };
  });
}

/**
 * Undo an import. Workbook: removes the plan lines and monthly figures it created (goals/recurring
 * stay — delete them individually). Broker trades: deletes the positions it created (ledger entries
 * voided, history kept).
 */
export async function rollbackImport(ctx: ServiceContext, batchId: string): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const [batch] = await c.db.select().from(importBatches).where(eq(importBatches.id, batchId));
    if (!batch || batch.status !== 'COMMITTED') throw new ServiceError('NOT_FOUND', 'Import not found or already rolled back');
    if (batch.kind === 'BROKER_TRADES_CSV') await rollbackTradesImport(c, batchId);
    if (batch.kind === 'BROKER_HOLDINGS_CSV') await rollbackHoldingsImport(c, batchId);
    await c.db.delete(budgetManualActuals).where(eq(budgetManualActuals.importBatchId, batchId));
    await c.db.delete(budgetLines).where(eq(budgetLines.importBatchId, batchId));
    await c.db.update(importBatches).set({ status: 'ROLLED_BACK', rolledBackAt: c.now }).where(eq(importBatches.id, batchId));
    await audit(c, 'import_batch', batchId, 'DELETE', { status: batch.status }, { status: 'ROLLED_BACK' });
  });
}

export async function listImports(db: DbOrTx) {
  return db.select().from(importBatches).orderBy(sql`${importBatches.createdAt} desc`);
}

