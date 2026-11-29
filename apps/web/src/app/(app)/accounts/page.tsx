import { Archive } from 'lucide-react';
import Link from 'next/link';
import { AccountDialog } from '@/components/accounts/account-form';
import { ACCOUNT_TYPE_LABEL, REPORTING_CLASS_LABEL } from '@/components/accounts/labels';
import { Money } from '@/components/money';
import { EmptyState, PageHeader } from '@/components/page';
import { QualityBadge } from '@/components/quality';
import { StatTile } from '@/components/stat-tile';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { readContext } from '@/server/auth/dal';
import { accountSummaries, loadPortfolio, netWorthDTO, valuePortfolio } from '@/server/queries/portfolio';
import { listInstitutions } from '@/server/services/accounts';

export const metadata = { title: 'Accounts' };

const ORDER = ['LIQUIDITY', 'SAVINGS', 'LONG_TERM', 'TRADING', 'OTHER'];

export default async function AccountsPage({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const ctx = await readContext();
  const showArchived = (await searchParams).archived === '1';
  const pc = await loadPortfolio(ctx.db);
  const pv = valuePortfolio(pc, ctx.now);
  const all = accountSummaries(pc, pv);
  const nw = netWorthDTO(pv.netWorth);
  const institutions = (await listInstitutions(ctx.db)).map((i) => i.name);
  const visible = all.filter((a) => a.archived === showArchived);

  return (
    <>
      <PageHeader
        title="Accounts"
        description="Every bank, savings, investment and trading account. Values are in your base currency; broker bonus credit is never counted as your money."
        actions={
          <>
            <Link href={showArchived ? '/accounts' : '/accounts?archived=1'} className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
              <Archive className="size-4" /> {showArchived ? 'Active accounts' : 'Archived'}
            </Link>
            <AccountDialog institutions={institutions} />
          </>
        }
      />
      {!showArchived ? (
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile label="Net worth" value={nw.total.value} quality={nw.total.quality} info="Sum of every account included in net worth, at today's prices and exchange rates. Excludes broker bonus credit." />
          <StatTile label="Liquid cash" value={nw.liquidCash.value} quality={nw.liquidCash.quality} />
          {nw.byReportingClass
            .filter((c) => c.key === 'TRADING' || c.key === 'LONG_TERM')
            .map((c) => (
              <StatTile key={c.key} label={REPORTING_CLASS_LABEL[c.key]!} value={c.value.value} quality={c.value.quality} />
            ))}
        </div>
      ) : null}
      {nw.excludedBrokerCredit.value && nw.excludedBrokerCredit.value !== '0' && !showArchived ? (
        <p className="mb-4 text-xs text-muted">
          Broker bonus credit excluded from net worth: <Money value={nw.excludedBrokerCredit.value} />
        </p>
      ) : null}

      {visible.length === 0 ? (
        <EmptyState title={showArchived ? 'No archived accounts' : 'No accounts yet'} action={showArchived ? undefined : <AccountDialog institutions={institutions} />}>
          {showArchived ? null : 'Start with your main bank account, then your Livret A, PEG/PERCOL, PEA, crypto and trading accounts. Starting balances are booked as opening balances, never as income.'}
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4">
          {ORDER.map((cls) => {
            const group = visible.filter((a) => a.reportingClass === cls);
            if (group.length === 0) return null;
            const total = nw.byReportingClass.find((c) => c.key === cls);
            return (
              <Card key={cls}>
                <CardHeader
                  title={REPORTING_CLASS_LABEL[cls]}
                  actions={!showArchived && total ? <span className="text-sm font-semibold"><Money value={total.value.value} /></span> : null}
                />
                <ul className="mt-2 divide-y divide-line">
                  {group.map((a) => (
                    <li key={a.id}>
                      <Link href={`/accounts/${a.id}`} className="flex items-center justify-between gap-4 px-5 py-3 hover:bg-surface-2/60">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-ink">{a.name}</p>
                          <p className="truncate text-xs text-muted">
                            {[a.institution, ACCOUNT_TYPE_LABEL[a.type], a.purpose].filter(Boolean).join(' · ')}
                            {!a.includeInNetWorth ? ' · not in net worth' : ''}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-0.5">
                          <span className="flex items-center gap-1.5 text-sm font-semibold">
                            <QualityBadge quality={a.value.quality} compact />
                            <Money value={a.value.value} />
                          </span>
                          <span className="flex items-center gap-1.5 text-xs text-muted">
                            {a.currency !== pc.settings.baseCurrency && a.cash[a.currency] ? <Money value={a.cash[a.currency]} currency={a.currency} tone="muted" /> : null}
                            {a.creditBase.value && a.creditBase.value !== '0' ? <Badge tone="warning">bonus <Money value={a.creditBase.value} /></Badge> : null}
                          </span>
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
