import Link from 'next/link';
import { SegmentedBar } from '@/components/charts/segmented-bar';
import { REPORTING_CLASS_LABEL } from '@/components/accounts/labels';
import { CashflowChart } from '@/components/dashboard/cashflow-chart';
import { ChangeBridge } from '@/components/dashboard/change-bridge';
import { NetWorthChart } from '@/components/dashboard/net-worth-chart';
import { GoalMeter, GoalStatusBadge } from '@/components/goals/goal-card';
import { Money, Pct } from '@/components/money';
import { EmptyState, PageHeader } from '@/components/page';
import { QualityBadge } from '@/components/quality';
import { StatTile } from '@/components/stat-tile';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { readContext } from '@/server/auth/dal';
import { PERIODS, dashboard, isPeriod } from '@/server/queries/dashboard';
import { loadPortfolio, valuePortfolio } from '@/server/queries/portfolio';

export const metadata = { title: 'Dashboard' };

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const ctx = await readContext();
  const sp = await searchParams;
  const period = isPeriod(sp.period) ? sp.period : '12m';
  const pc = await loadPortfolio(ctx.db);
  const pv = valuePortfolio(pc, ctx.now);
  const d = await dashboard(ctx.db, pc, pv, period, ctx.now);
  const { baseCurrency } = pc.settings;
  const cls = (key: string) => d.netWorth.byReportingClass.find((b) => b.key === key)?.value ?? { value: '0', quality: { status: 'OK' as const, issues: [] } };

  if (d.empty) {
    return (
      <>
        <PageHeader title="Dashboard" description="Your financial command center." />
        <EmptyState
          title="Nothing to show yet"
          action={
            <Button asChild variant="primary">
              <Link href="/accounts">Add your first account</Link>
            </Button>
          }
        >
          Start with your accounts and their current balances (nothing is assumed), or import your budget workbook.
        </EmptyState>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Dashboard" description="Everything you own, valued with the latest prices and rates you recorded. Missing or estimated figures are flagged, never guessed.">
        <nav aria-label="Period" className="flex flex-wrap gap-1">
          {Object.entries(PERIODS).map(([key, label]) => (
            <Link
              key={key}
              href={key === '12m' ? '/' : `/?period=${key}`}
              aria-current={key === period ? 'page' : undefined}
              className={cn('rounded-lg px-3 py-1.5 text-xs font-medium', key === period ? 'bg-accent-soft text-accent' : 'text-ink-2 hover:bg-surface-2 hover:text-ink')}
            >
              {label}
            </Link>
          ))}
        </nav>
      </PageHeader>

      <section className="mb-6 grid gap-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,2fr)]" aria-label="Net worth">
        <div className="flex flex-col justify-between gap-3 rounded-xl border border-line bg-surface px-5 py-4">
          <div className="flex items-center gap-2 text-xs text-muted">
            Net worth <QualityBadge quality={d.netWorth.total.quality} />
          </div>
          <p className="text-4xl font-semibold tracking-tight text-ink">
            <Money value={d.netWorth.total.value} />
          </p>
          <p className="text-sm text-ink-2">
            <Money value={d.change.change.value} tone="pnl" /> <span className="text-muted">· {PERIODS[period].toLowerCase()}</span>
          </p>
          {d.netWorth.excludedBrokerCredit.value && d.netWorth.excludedBrokerCredit.value !== '0' ? (
            <p className="text-[11px] text-muted">
              Excludes <Money value={d.netWorth.excludedBrokerCredit.value} /> of broker bonus credit (not your money).
            </p>
          ) : null}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatTile label="Current accounts" value={cls('LIQUIDITY').value} quality={cls('LIQUIDITY').quality} />
          <StatTile label="Savings" value={cls('SAVINGS').value} quality={cls('SAVINGS').quality} />
          <StatTile label="Investments" value={cls('LONG_TERM').value} quality={cls('LONG_TERM').quality} />
          <StatTile label="Trading" value={cls('TRADING').value} quality={cls('TRADING').quality} info="Your money on trading accounts (open results included, broker bonus excluded)." />
          <StatTile label="Income" value={d.change.income} footer={PERIODS[period]} />
          <StatTile label="Expenses" value={d.spent} footer={PERIODS[period]} />
          <StatTile label="Savings rate" value={d.savingsRate} kind="percent" info="(Income − expenses) ÷ income over the period, from recorded transactions." />
          <StatTile
            label="Unrealised P&L"
            value={d.unrealized.value}
            tone="pnl"
            quality={d.unrealized.quality}
            info={
              <>
                Open positions and holdings at today&apos;s prices — not locked in. The footer shows what was realised over the period: trading <Money value={d.realized.trading} tone="pnl" />, investment sales{' '}
                <Money value={d.realized.investments.value} tone="pnl" />.
              </>
            }
            footer={
              <>
                realised <Money value={d.realized.total.value} tone="pnl" /> · {PERIODS[period].toLowerCase()}
              </>
            }
          />
        </div>
      </section>

      <div className="mb-6 grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <NetWorthChart points={d.history} currency={baseCurrency} periodLabel={PERIODS[period]} />
        <ChangeBridge change={d.change} periodLabel={PERIODS[period]} />
      </div>

      <div className="mb-6 grid gap-4 xl:grid-cols-2">
        <CashflowChart months={d.cashflow} currency={baseCurrency} />
        <SegmentedBar
          title="Allocation"
          description="Share of what you own today, by role."
          currency={baseCurrency}
          parts={d.netWorth.byReportingClass.filter((b) => b.value.value !== null).map((b) => ({ key: b.key, label: REPORTING_CLASS_LABEL[b.key] ?? b.key, value: b.value.value!, share: b.share }))}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Goals" actions={<Link href="/goals" className="text-xs text-accent hover:underline">All goals</Link>} />
          <CardBody>
            {d.goals.length === 0 ? (
              <p className="text-sm text-muted">No active goal. <Link href="/goals" className="text-accent hover:underline">Create one</Link> and link the accounts that hold the money.</p>
            ) : (
              <ul className="flex flex-col gap-4">
                {d.goals.map((g) => (
                  <li key={g.id} className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium text-ink">{g.name}</span>
                        <GoalStatusBadge status={g.status} />
                      </span>
                      <span className="text-xs text-ink-2">
                        <Money value={g.current.value} />
                        {g.target ? (
                          <>
                            {' '}
                            / <Money value={g.target} />
                          </>
                        ) : null}
                        {g.progress ? <Pct value={g.progress} decimals={0} className="ml-2 text-muted" /> : null}
                      </span>
                    </div>
                    <GoalMeter progress={g.progress} label={`${g.name}: progress`} small />
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Accounts" actions={<Link href="/accounts" className="text-xs text-accent hover:underline">Manage</Link>} />
          <CardBody>
            <ul className="divide-y divide-line text-sm">
              {d.accounts.slice(0, 8).map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 py-1.5">
                  <Link href={`/accounts/${a.id}`} className="min-w-0 truncate hover:text-accent">
                    {a.name} <span className="text-xs text-muted">· {REPORTING_CLASS_LABEL[a.reportingClass] ?? a.reportingClass}</span>
                  </Link>
                  <span className="inline-flex items-center gap-1">
                    <QualityBadge quality={a.value.quality} compact />
                    <Money value={a.value.value} />
                  </span>
                </li>
              ))}
            </ul>
            {d.accounts.length > 8 ? <p className="mt-2 text-xs text-muted">+ {d.accounts.length - 8} more</p> : null}
          </CardBody>
        </Card>
      </div>

      {d.issues.length ? (
        <Card className="mt-6">
          <CardHeader title="Data to check" description="Figures above that depend on missing, stale or estimated data." />
          <CardBody>
            <ul className="flex flex-col gap-1 text-xs">
              {d.issues.slice(0, 12).map((i) => (
                <li key={i.message} className={cn(i.status === 'MISSING' ? 'text-negative' : i.status === 'OK' ? 'text-ink-2' : 'text-warning')}>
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
