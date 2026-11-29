import { addMonthsToKey, isMonthKey, localDateOf } from '@fcc/engine';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { AddLineDialog, BudgetSection, CopyMonthButton, RecurringList, ReviewForm } from '@/components/budget/budget-widgets';
import { RecurringDialog } from '@/components/budget/recurring-dialog';
import { Money } from '@/components/money';
import { PageHeader } from '@/components/page';
import { StatTile } from '@/components/stat-tile';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { formatMonth } from '@/lib/format';
import { readContext } from '@/server/auth/dal';
import { budgetView } from '@/server/queries/budget';
import { loadEntryOptions } from '@/server/queries/options';
import { loadPortfolio } from '@/server/queries/portfolio';

export const metadata = { title: 'Budget' };

export default async function BudgetPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const ctx = await readContext();
  const sp = await searchParams;
  const pc = await loadPortfolio(ctx.db);
  const month = sp.month && isMonthKey(sp.month) ? sp.month : localDateOf(ctx.now, pc.settings.timeZone).slice(0, 7);
  const [b, options] = await Promise.all([budgetView(ctx.db, pc, month, ctx.now), loadEntryOptions(ctx.db)]);
  const { locale } = pc.settings;
  const hasPlan = Object.values(b.sections).some((s) => s.lines.length > 0);
  const cats = options.categories.filter((c) => !c.systemKey);
  const accs = options.accounts.map((a) => ({ id: a.id, name: a.name }));

  return (
    <>
      <PageHeader
        title="Budget"
        description="Planned vs actual. Actuals come from your recorded transactions — or, for months before tracking started, from monthly figures (e.g. the Excel import)."
        actions={
          <>
            <RecurringDialog accounts={accs} categories={cats} />
            <AddLineDialog month={month} categories={cats} accounts={accs} />
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-3">
          <Link href={`/budget?month=${addMonthsToKey(month, -1)}`} className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink" aria-label="Previous month">
            <ChevronLeft className="size-4" />
          </Link>
          <span className="min-w-36 text-center text-sm font-semibold capitalize text-ink">{formatMonth(month, locale)}</span>
          <Link href={`/budget?month=${addMonthsToKey(month, 1)}`} className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink" aria-label="Next month">
            <ChevronRight className="size-4" />
          </Link>
          <Badge>{b.period === 'FUTURE' ? 'future' : b.period === 'CURRENT' ? 'in progress' : 'closed'}</Badge>
          {b.coverage !== 'LEDGER' ? <Badge tone="warning">{b.coverage === 'MANUAL_ONLY' ? 'monthly figures only' : 'partly tracked'}</Badge> : null}
        </div>
      </PageHeader>

      {!hasPlan ? (
        <Card className="mb-6">
          <CardBody className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink-2">
            No plan for this month yet.
            <CopyMonthButton from={addMonthsToKey(month, -1)} to={month} />
          </CardBody>
        </Card>
      ) : null}

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatTile label="Income" value={b.sections.income.actual.value} quality={b.sections.income.actual.quality} footer={<>planned <Money value={b.sections.income.planned} /></>} />
        <StatTile label="Savings & investing" value={b.sections.savings.actual.value} quality={b.sections.savings.actual.quality} footer={<>planned <Money value={b.sections.savings.planned} /></>} info="Net money moved into the accounts you plan to save in. A move between two savings accounts does not count twice." />
        <StatTile label="Expenses" value={b.sections.expenses.actual.value} quality={b.sections.expenses.actual.quality} footer={<>planned <Money value={b.sections.expenses.planned} /></>} />
        <StatTile label="Remaining (reste du mois)" value={b.remaining.actual.value} tone="pnl" quality={b.remaining.actual.quality} footer={<>planned <Money value={b.remaining.planned} tone="pnl" /></>} info="Income + money taken out of accounts − savings − expenses." />
        <StatTile label="Savings rate" value={b.savingsRate.actual.value} kind="percent" quality={b.savingsRate.actual.quality} info="(Income − expenses) ÷ income." />
      </div>
      {Number(b.unallocatedPlan) < 0 ? (
        <p className="mb-4 rounded-lg bg-warning-soft px-4 py-2 text-sm text-warning">
          The plan allocates <Money value={b.unallocatedPlan.replace('-', '')} /> more than planned income.
        </p>
      ) : null}

      <div className="mb-6 grid gap-4 xl:grid-cols-2">
        <div className="flex flex-col gap-4">
          <BudgetSection title="Income" kind="INCOME" month={month} {...b.sections.income} />
          <BudgetSection title="Capital moved in (not income)" kind="TRANSFER_IN" month={month} {...b.sections.transfersIn} />
          <BudgetSection title="Savings & investing" kind="SAVINGS" month={month} {...b.sections.savings} />
        </div>
        <div className="flex flex-col gap-4">
          <BudgetSection title="Expenses" kind="EXPENSE" month={month} {...b.sections.expenses} />
          {b.unplanned.length ? (
            <Card>
              <CardHeader title="Not in the plan" description="Spending or income in categories without a plan line — included in the totals." />
              <CardBody>
                <ul className="divide-y divide-line text-sm">
                  {b.unplanned.map((u) => (
                    <li key={`${u.categoryId}-${u.side}`} className="flex justify-between py-1.5">
                      <span>{u.name}</span>
                      <Money value={u.side === 'INCOME' ? u.actual : `-${u.actual}`} tone="pnl" />
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Recurring this month" description="Forecast only — confirm to record the real transaction." />
            <CardBody>
              <RecurringList items={b.forecast} />
            </CardBody>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader title="Monthly review" description="Your workbook's “Bilan / notes”, kept for every month." />
        <CardBody>
          <ReviewForm month={month} initial={b.review} />
        </CardBody>
      </Card>
    </>
  );
}
