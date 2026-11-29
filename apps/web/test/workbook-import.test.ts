import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeWorkbook } from '@/server/importers/workbook';

const FILE = path.resolve(import.meta.dirname, '../../../Budget_Objectifs_Sep2026_Jun2027.xlsx');

describe.skipIf(!existsSync(FILE))('workbook analysis on the real Budget_Objectifs file', () => {
  it('finds the 10 months, the data, and the documented inconsistencies', async () => {
    const a = await analyzeWorkbook(readFileSync(FILE), 'Budget_Objectifs_Sep2026_Jun2027.xlsx');
    expect(a.months.map((m) => m.month)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06']);
    const oct = a.months.find((m) => m.month === '2026-10')!;
    expect(oct.hasActuals).toBe(true);
    expect(oct.income.map((l) => [l.label, l.planned, l.actual])).toEqual([
      ['Salaire', '2550', '2550'],
      ['Airbnb', '836', '1300'],
      ['Trading', '200', '0'],
    ]);
    expect(oct.savings.find((l) => l.label === 'Livret A')!.actual).toBe('1220');
    const autres = oct.expenses.find((l) => l.key.startsWith('autres'))!;
    expect(autres.label).toBe('Autres Dépenses');
    expect(autres.details.map((d) => d.amount)).toEqual(['236', '20', '65', '70']);
    expect(a.months.find((m) => m.month === '2026-09')!.hasActuals).toBe(false);
    expect(a.months.find((m) => m.month === '2026-11')!.partial).toBe(true);

    const codes = a.issues.map((i) => i.code);
    for (const c of ['SUMMARY_WRONG_REFERENCE', 'TRADING_AS_INCOME', 'DETAIL_MISMATCH', 'NO_ACTUALS', 'PARTIAL_ACTUALS', 'PLAN_OVER_ALLOCATED', 'INVALID_DATE', 'GOAL_TARGET_ZERO', 'HARDCODED_PROGRESS', 'CONFLICTING_GOALS', 'GOAL_EQUALS_ACCOUNT']) {
      expect(codes, c).toContain(c);
    }
    expect(a.issues.find((i) => i.code === 'DETAIL_MISMATCH')!.message).toMatch(/391 but 400 was recorded \(9 unexplained\)/);

    expect(a.goals.filter((g) => g.source === 'MARRIAGE_SHEET').map((g) => [g.name, g.target, g.deadline])).toEqual([
      ['Mariage', '22000', null],
      ['Bague + alliances', '5000', '2027-04-01'],
      ['Honeymoon', '3000', '2028-05-01'],
      ['Extras', '3000', '2028-06-01'],
    ]);
    expect(a.supports.map((sp) => [sp.label, sp.current, sp.target])).toContainEqual(['PEG', '11600', '14500']);
    expect(a.recurring.map((r) => r.label)).toContain('Électricité');
    expect(a.modifiedAt?.slice(0, 10)).toBe('2026-11-01');
  });
});

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { budgetLines, goals as goalsTable, recurringRules } from '@/server/db/schema';
import { commitWorkbook, rollbackImport, suggestMappings } from '@/server/importers/workbook-commit';
import { budgetView } from '@/server/queries/budget';
import { loadPortfolio } from '@/server/queries/portfolio';
import { createAccount } from '@/server/services/accounts';
import type { ServiceContext } from '@/server/services/context';
import { setSetting } from '@/server/services/reference';
import { testDb } from './support/db';

describe.skipIf(!existsSync(FILE))('workbook import end to end', () => {
  let h: DbHandle;
  let ctx: ServiceContext;
  beforeAll(async () => {
    h = await testDb();
    ctx = { db: h.db, userId: null, now: new Date('2026-11-14T12:00:00Z') };
  });
  afterAll(async () => {
    await h?.close();
  });

  it('imports plans, monthly figures, goals and recurring items; budget reproduces the workbook', async () => {
    const bank = (await createAccount(ctx, { name: 'Boursorama', type: 'BANK', currency: 'EUR' })).id;
    await createAccount(ctx, { name: 'Livret A', type: 'CASH_SAVINGS', currency: 'EUR' });
    await createAccount(ctx, { name: 'PEG GE HealthCare', type: 'EMPLOYEE_SAVINGS', currency: 'EUR' });
    await createAccount(ctx, { name: 'PEA', type: 'PEA', currency: 'EUR' });
    await createAccount(ctx, { name: 'CFD Day trading', type: 'CFD_BROKER', currency: 'EUR' });
    await setSetting(ctx, 'ledgerStartDate', '2026-11-01');

    const bytes = new Uint8Array(readFileSync(FILE));
    const analysis = await analyzeWorkbook(bytes, 'budget.xlsx');
    const map = await suggestMappings(h.db, analysis);
    expect(Object.keys(map.categories)).toEqual(expect.arrayContaining(['salaire', 'airbnb', 'loyer', 'charges', 'courses', 'sorties loisirs', 'restaurants loisirs', 'transport', 'sport', 'abonnements', 'autres']));
    expect(Object.keys(map.accounts)).toEqual(expect.arrayContaining(['livret a', 'peg', 'pea', 'trading']));

    const cats = await h.db.query.categories.findMany();
    const catId = (name: string) => cats.find((c) => c.name === name)!.id;
    const options = {
      categoryMap: map.categories,
      accountMap: map.accounts,
      months: analysis.months.map((m) => m.month),
      importActuals: true,
      goals: 'MARRIAGE_SHEET' as const,
      recurring: { accountId: bank, dayOfMonth: 5, items: [{ label: 'Électricité', categoryId: catId('Électricité') }, { label: 'Internet', categoryId: catId('Internet') }] },
    };
    const r1 = await commitWorkbook(ctx, bytes, 'budget.xlsx', options);
    expect(r1.counts.monthlyFigures).toBeGreaterThan(5);
    expect(r1.counts.goals).toBe(5); // parent + 4
    expect(r1.counts.recurring).toBe(2);

    const pc = await loadPortfolio(h.db);
    const oct = await budgetView(h.db, pc, '2026-10', ctx.now);
    expect(oct.coverage).toBe('MANUAL_ONLY');
    expect(oct.sections.income.actual.value).toBe('3850');
    expect(oct.sections.savings.actual.value).toBe('1920');
    expect(oct.sections.expenses.actual.value).toBe('1902');
    expect(oct.sections.transfersIn.planned).toBe('200'); // "Trading" income → capital moved in
    const nov = await budgetView(h.db, pc, '2026-11', ctx.now);
    expect(nov.unallocatedPlan).toBe('-42');
    expect(nov.coverage).toBe('LEDGER');

    const before = (await h.db.select().from(budgetLines)).length;
    const r2 = await commitWorkbook(ctx, bytes, 'budget.xlsx', options);
    expect((await h.db.select().from(budgetLines)).length).toBe(before);
    expect(r2.skipped.join(' ')).toMatch(/imported before/);
    expect((await h.db.select().from(goalsTable)).length).toBe(5);
    expect((await h.db.select().from(recurringRules)).length).toBe(2);

    await rollbackImport(ctx, r2.batchId);
    expect((await h.db.select().from(budgetLines).where(eq(budgetLines.importBatchId, r2.batchId))).length).toBe(0);
    const wedding = (await h.db.select().from(goalsTable)).find((g) => g.name === 'Mariage (réception)')!;
    expect(wedding.targetAmount).toBe('22000');
    expect(wedding.targetDate).toBeNull();
    expect(wedding.notes).toMatch(/invalid deadline "31\/9\/2027"/);
  });
});
