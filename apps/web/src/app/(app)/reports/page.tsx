import { ChevronLeft, ChevronRight, FileSpreadsheet, FileText } from 'lucide-react';
import Link from 'next/link';
import { REPORTING_CLASS_LABEL } from '@/components/accounts/labels';
import { ChangeBridge } from '@/components/dashboard/change-bridge';
import { Money, Num, Pct } from '@/components/money';
import { PageHeader } from '@/components/page';
import { QualityBadge } from '@/components/quality';
import { PrintButton } from '@/components/reports/print-button';
import { StatTile } from '@/components/stat-tile';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { formatMoney, formatMonth } from '@/lib/format';
import { cn } from '@/lib/utils';
import { readContext } from '@/server/auth/dal';
import { loadPortfolio } from '@/server/queries/portfolio';
import { type CategoryRow, buildReport, reportPeriod } from '@/server/queries/report';

export const metadata = { title: 'Reports' };

const KINDS = [
  ['month', 'Month'],
  ['quarter', 'Quarter'],
  ['year', 'Year'],
] as const;

function CategoryTable({ rows, empty }: { rows: CategoryRow[]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <Table>
      <thead>
        <tr>
          <Th>Category</Th>
          <Th numeric>Amount</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <Tr key={r.categoryId ?? r.name}>
            <Td>
              {r.parent ? <span className="text-muted">{r.parent} › </span> : null}
              {r.name}
            </Td>
            <Td numeric>
              <Money value={r.amount} />
            </Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ kind?: string; key?: string }> }) {
  const ctx = await readContext();
  const sp = await searchParams;
  const pc = await loadPortfolio(ctx.db);
  const { locale, timeZone } = pc.settings;
  const period = reportPeriod(sp.kind, sp.key, ctx.now, timeZone, locale);
  const r = await buildReport(ctx.db, pc, period, ctx.now);
  const q = `kind=${period.kind}&key=${period.key}`;
  const href = (key: string) => `/reports?kind=${period.kind}&key=${key}`;

  return (
    <>
      <PageHeader
        title={
          <>
            Report · <span className="capitalize">{period.label}</span>
          </>
        }
        description="Built from your recorded data only. Months before transaction tracking started use your monthly figures; missing data is listed at the bottom."
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Button asChild size="sm">
              <a href={`/reports/export?format=csv&dataset=summary&${q}`} download>
                <FileText /> CSV summary
              </a>
            </Button>
            <Button asChild size="sm">
              <a href={`/reports/export?format=csv&dataset=transactions&${q}`} download>
                <FileText /> CSV transactions
              </a>
            </Button>
            <Button asChild size="sm">
              <a href={`/reports/export?format=xlsx&${q}`} download>
                <FileSpreadsheet /> Excel
              </a>
            </Button>
            <PrintButton />
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <div className="flex gap-1" role="group" aria-label="Report type">
            {KINDS.map(([k, label]) => (
              <Link key={k} href={`/reports?kind=${k}`} aria-current={k === period.kind ? 'page' : undefined} className={cn('rounded-lg px-3 py-1.5 text-xs font-medium', k === period.kind ? 'bg-accent-soft text-accent' : 'text-ink-2 hover:bg-surface-2 hover:text-ink')}>
                {label}
              </Link>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <Link href={href(period.prevKey)} className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink" aria-label="Previous period">
              <ChevronLeft className="size-4" />
            </Link>
            <span className="min-w-32 text-center text-sm font-semibold capitalize text-ink">{period.label}</span>
            {period.nextKey ? (
              <Link href={href(period.nextKey)} className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink" aria-label="Next period">
                <ChevronRight className="size-4" />
              </Link>
            ) : (
              <span className="p-1.5 text-line" aria-hidden="true">
                <ChevronRight className="size-4" />
              </span>
            )}
          </div>
          {period.partial ? <Badge tone="warning">in progress — figures to date</Badge> : null}
          {r.totals.fromMonthlyFigures.length ? <Badge>monthly figures: {r.totals.fromMonthlyFigures.map((m) => formatMonth(m, locale)).join(', ')}</Badge> : null}
        </div>
      </PageHeader>

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-6">
        <StatTile className="col-span-2" label="Net worth at the end" value={r.change.end.value} quality={r.change.end.quality} delta={r.change.change.value} deltaLabel="over the period" />
        <StatTile label="Income" value={r.totals.income} />
        <StatTile label="Expenses" value={r.totals.expenses} />
        <StatTile label="Saved" value={r.totals.saved} tone="pnl" footer={r.totals.savingsRate !== null ? <>rate <Pct value={r.totals.savingsRate} decimals={0} /></> : undefined} />
        <StatTile label="Trading (realised)" value={r.trading.realized} tone="pnl" footer={r.trading.stats ? `${r.trading.stats.count} closed trade${r.trading.stats.count === 1 ? '' : 's'}` : 'no closed trade'} />
      </div>

      <div className="mb-6 grid gap-4 xl:grid-cols-3">
        <div className="break-inside-avoid">
          <ChangeBridge change={r.change} periodLabel={period.label} />
        </div>
        <Card className="break-inside-avoid">
          <CardHeader title="Income by category" />
          <CardBody className="px-0 sm:px-2">
            <CategoryTable rows={r.income} empty="No income recorded." />
          </CardBody>
        </Card>
        <Card className="break-inside-avoid">
          <CardHeader title="Expenses by category" description="Refunds are deducted." />
          <CardBody className="px-0 sm:px-2">
            <CategoryTable rows={r.expenses} empty="No expense recorded." />
          </CardBody>
        </Card>
      </div>

      <Card className="mb-6 break-inside-avoid">
        <CardHeader title="Budget: planned vs actual" description={period.months.length > 1 ? `Sum of ${period.months.length} monthly plans.` : undefined} />
        <CardBody className="px-0 sm:px-2">
          {r.budget.lines.length === 0 ? (
            <p className="px-3 text-sm text-muted">No plan for this period.</p>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Line</Th>
                  <Th numeric>Planned</Th>
                  <Th numeric>Actual</Th>
                  <Th numeric>Actual − planned</Th>
                </tr>
              </thead>
              <tbody>
                {r.budget.sections.map((s) => (
                  <SectionRows key={s.key} title={s.title} lowerIsBetter={s.key === 'expenses'} planned={s.planned} actual={s.actual} lines={r.budget.lines.filter((l) => l.section === s.title)} fmt={(x) => formatMoney(x, { locale, currency: pc.settings.baseCurrency, signed: true })} />
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <div className="mb-6 grid gap-4 xl:grid-cols-2">
        <Card className="break-inside-avoid">
          <CardHeader title="Trading" description="Trades closed in the period; result from the ledger (P&L, commissions, swaps)." />
          <CardBody>
            {r.trading.accounts === 0 ? (
              <p className="text-sm text-muted">No trading account.</p>
            ) : (
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
                <Fact label="Realised result"><Money value={r.trading.realized} tone="pnl" /></Fact>
                <Fact label="Closed trades">{r.trading.stats?.count ?? 0}</Fact>
                <Fact label="Win rate">{r.trading.stats ? <Pct value={r.trading.stats.winRate} decimals={0} /> : '—'}</Fact>
                <Fact label="Profit factor">{r.trading.stats?.profitFactor ? <Num value={r.trading.stats.profitFactor} decimals={2} /> : '—'}</Fact>
                <Fact label="Expectancy / trade">{r.trading.stats ? <Money value={r.trading.stats.expectancy} tone="pnl" /> : '—'}</Fact>
                <Fact label="Largest loss">{r.trading.stats ? <Money value={r.trading.stats.largestLoss} tone="pnl" /> : '—'}</Fact>
              </dl>
            )}
            {r.trading.accounts > 0 && r.trading.other !== '0' ? (
              <p className="mt-3 text-xs text-muted">
                Of the realised result, <Money value={r.trading.stats?.netPnl ?? '0'} tone="pnl" /> comes from trades closed in the period and <Money value={r.trading.other} tone="pnl" /> from other entries (summary results, fees not linked to a trade).
              </p>
            ) : null}
          </CardBody>
        </Card>
        <Card className="break-inside-avoid">
          <CardHeader title="Long-term investments" description="Contributions are money you moved in — not performance." />
          <CardBody>
            {r.investments.accounts === 0 ? (
              <p className="text-sm text-muted">No long-term investment account.</p>
            ) : (
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
                <Fact label="Value at start"><Money value={r.investments.start.value} /> <QualityBadge quality={r.investments.start.quality} compact /></Fact>
                <Fact label="Value at end"><Money value={r.investments.end.value} /> <QualityBadge quality={r.investments.end.quality} compact /></Fact>
                <Fact label="Net contributions"><Money value={r.investments.contributions} /></Fact>
                <Fact label="Dividends, interest & fees"><Money value={r.investments.incomeAndCosts} tone="pnl" /></Fact>
                <Fact label="Realised gains"><Money value={r.investments.realized.value} tone="pnl" /></Fact>
              </dl>
            )}
          </CardBody>
        </Card>
      </div>

      <Card className="mb-6 break-inside-avoid">
        <CardHeader title="Accounts" description="Values at the start and end of the period, with the prices and rates known on those dates." />
        <CardBody className="px-0 sm:px-2">
          <Table>
            <thead>
              <tr>
                <Th>Account</Th>
                <Th className="hidden sm:table-cell">Role</Th>
                <Th numeric>Start</Th>
                <Th numeric>End</Th>
              </tr>
            </thead>
            <tbody>
              {r.accounts.map((a) => (
                <Tr key={a.id}>
                  <Td className="font-medium">{a.name}</Td>
                  <Td className="hidden text-ink-2 sm:table-cell">{REPORTING_CLASS_LABEL[a.reportingClass] ?? a.reportingClass}</Td>
                  <Td numeric>
                    <span className="inline-flex items-center gap-1"><QualityBadge quality={a.start.quality} compact /><Money value={a.start.value} /></span>
                  </Td>
                  <Td numeric>
                    <span className="inline-flex items-center gap-1"><QualityBadge quality={a.end.quality} compact /><Money value={a.end.value} /></span>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </CardBody>
      </Card>

      <Card className="mb-6 break-inside-avoid">
        <CardHeader title="Monthly observations" description="Your “Bilan / notes” for each month." actions={<Link href={`/budget?month=${period.months.at(-1)}`} className="text-xs text-accent hover:underline print:hidden">Write in Budget</Link>} />
        <CardBody>
          {r.observations.length === 0 ? (
            <p className="text-sm text-muted">No observation written for this period.</p>
          ) : (
            <div className="flex flex-col gap-4">
              {r.observations.map((o) => (
                <article key={o.month} className="text-sm">
                  <h3 className="mb-1 font-semibold capitalize text-ink">
                    {formatMonth(o.month, locale)} {o.mood ? <span className="text-xs font-normal text-muted">· mood {o.mood}/5</span> : null}
                  </h3>
                  <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                    {o.wentWell ? <Note label="What went well">{o.wentWell}</Note> : null}
                    {o.overBudget ? <Note label="Over budget">{o.overBudget}</Note> : null}
                    {o.why ? <Note label="Why">{o.why}</Note> : null}
                    {o.nextActions ? <Note label="Next actions">{o.nextActions}</Note> : null}
                    {o.tradingReview ? <Note label="Trading review">{o.tradingReview}</Note> : null}
                  </dl>
                </article>
              ))}
            </div>
          )}
        </CardBody>
      </Card>

      {r.issues.length ? (
        <Card className="break-inside-avoid">
          <CardHeader title="Data to check" />
          <CardBody>
            <ul className="flex flex-col gap-1 text-xs">
              {r.issues.map((i) => (
                <li key={i.message} className={i.status === 'MISSING' ? 'text-negative' : i.status === 'OK' ? 'text-ink-2' : 'text-warning'}>
                  {i.message}
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : null}
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] text-muted">{label}</dt>
      <dd className="text-ink">{children}</dd>
    </div>
  );
}

function Note({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] text-muted">{label}</dt>
      <dd className="whitespace-pre-line text-ink-2">{children}</dd>
    </div>
  );
}

function SectionRows({ title, lowerIsBetter, fmt, planned, actual, lines }: { title: string; lowerIsBetter: boolean; fmt: (x: string) => string; planned: string; actual: { value: string | null; quality: { status: 'OK' | 'ESTIMATED' | 'STALE' | 'MISSING'; issues: Array<{ code: string; status: string; message: string }> } }; lines: Array<{ label: string; planned: string; actual: string | null; variance: string | null }> }) {
  return (
    <>
      <tr className="bg-surface-2/60">
        <Td className="font-semibold">{title}</Td>
        <Td numeric className="font-semibold"><Money value={planned} /></Td>
        <Td numeric className="font-semibold">
          <span className="inline-flex items-center gap-1"><QualityBadge quality={actual.quality} compact /><Money value={actual.value} /></span>
        </Td>
        <Td numeric />
      </tr>
      {lines.map((l) => (
        <Tr key={`${title}-${l.label}`}>
          <Td className="pl-6 text-ink-2">{l.label}</Td>
          <Td numeric><Money value={l.planned} /></Td>
          <Td numeric><Money value={l.actual} /></Td>
          <Td numeric>
            {l.variance === null || l.variance === '0' ? (
              <span className="text-muted">{l.variance === null ? '—' : fmt('0')}</span>
            ) : (
              <span className={(l.variance.startsWith('-') ? lowerIsBetter : !lowerIsBetter) ? 'text-positive' : 'text-negative'}>
                {fmt(l.variance)} <span className="text-[11px]">{l.variance.startsWith('-') ? 'under plan' : 'over plan'}</span>
              </span>
            )}
          </Td>
        </Tr>
      ))}
    </>
  );
}
