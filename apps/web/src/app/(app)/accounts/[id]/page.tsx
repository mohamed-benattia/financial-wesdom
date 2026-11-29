import { dec, tradingCapital } from '@fcc/engine';
import { notFound } from 'next/navigation';
import { AccountDialog } from '@/components/accounts/account-form';
import { ArchiveButton, DeleteSnapshotButton } from '@/components/accounts/account-actions';
import { ACCOUNT_TYPE_LABEL, REPORTING_CLASS_LABEL, VALUATION_MODE_LABEL } from '@/components/accounts/labels';
import { SnapshotDialog } from '@/components/accounts/snapshot-form';
import { Money } from '@/components/money';
import { PageHeader } from '@/components/page';
import { QualityBadge } from '@/components/quality';
import { StatTile } from '@/components/stat-tile';
import { TransactionTable, type TxRow } from '@/components/transactions/transaction-table';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { formatDate } from '@/lib/format';
import { readContext } from '@/server/auth/dal';
import { loadEntryOptions } from '@/server/queries/options';
import { accountSummaries, ledgerBalanceAt, loadPortfolio, valuePortfolio } from '@/server/queries/portfolio';
import { listTransactions } from '@/server/queries/transactions';
import { listInstitutions } from '@/server/services/accounts';
import { listSnapshots } from '@/server/services/snapshots';

export default async function AccountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await readContext();
  const pc = await loadPortfolio(ctx.db);
  const account = pc.accounts.find((a) => a.id === id);
  if (!account) notFound();
  const pv = valuePortfolio(pc, ctx.now);
  const summary = accountSummaries(pc, pv).find((a) => a.id === id)!;
  const [txs, snapshots, options, institutions] = await Promise.all([
    listTransactions(ctx.db, { accountId: id, limit: 2000 }),
    listSnapshots(ctx, id),
    loadEntryOptions(ctx.db),
    listInstitutions(ctx.db),
  ]);
  const { locale, timeZone, baseCurrency } = pc.settings;

  // running balance in the account currency (rows are newest first)
  let running = dec(0);
  const chronological = [...txs.rows].reverse().map((r) => {
    if (r.currency === account.currency && r.cashAmount) running = running.plus(r.cashAmount);
    return { ...r, runningBalance: running.toFixed() };
  });
  const rows: TxRow[] = chronological.reverse();

  const capital = account.isTrading
    ? tradingCapital({
        accountIds: [id],
        transactions: pc.ledger,
        snapshots: pc.snapshots,
        currency: account.currency,
        baseCurrency,
        fx: pc.fx,
        timeZone,
        asOf: ctx.now,
        openPositionsAt: (at) => pc.openPositionsAt(id, at),
        snapshotStaleAfterDays: pc.settings.staleness.snapshotDays,
      })
    : null;

  const snapshotKind = account.isTrading ? 'TRADING' : account.valuationMode === 'SNAPSHOT' ? 'STATEMENT' : 'BANK';

  return (
    <>
      <PageHeader
        title={account.name}
        description={[summary.institution, ACCOUNT_TYPE_LABEL[account.type], REPORTING_CLASS_LABEL[account.reportingClass], account.purpose].filter(Boolean).join(' · ')}
        actions={
          <>
            <SnapshotDialog accountId={id} currency={account.currency} kind={snapshotKind} />
            <AccountDialog
              institutions={institutions.map((i) => i.name)}
              edit={{
                id,
                values: {
                  name: account.name,
                  type: account.type,
                  currency: account.currency,
                  institutionName: summary.institution ?? '',
                  reportingClass: account.reportingClass,
                  valuationMode: account.valuationMode,
                  costMethod: account.costMethod,
                  includeInNetWorth: account.includeInNetWorth,
                  isTrading: account.isTrading,
                  hasCredit: account.hasCredit,
                  purpose: account.purpose ?? '',
                  notes: account.notes ?? '',
                },
              }}
            />
            <ArchiveButton id={id} archived={!!account.archivedAt} />
          </>
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={`Value (${baseCurrency})`} value={summary.value.value} quality={summary.value.quality} info={`Valuation: ${VALUATION_MODE_LABEL[account.valuationMode]}. Broker bonus credit is excluded.`} />
        <StatTile label={`Balance (${account.currency})`} value={summary.cash[account.currency] ?? '0'} currency={account.currency} info="Cash balance computed from the ledger (all recorded transactions)." />
        {capital ? (
          <>
            <StatTile label="Net trading result" value={capital.netTradingPerformance.value?.toFixed() ?? null} currency={account.currency} tone="pnl" quality={capital.netTradingPerformance.quality} info="Realised P&L + commissions + swaps + other results + floating P&L. Deposits, withdrawals and bonuses are excluded by construction." />
            <StatTile label="Bonus credit (not yours)" value={capital.bonus.current.toFixed()} currency={account.currency} info="Broker credit/bonus. Kept out of your balance, your net worth and your performance." />
          </>
        ) : (
          <>
            <StatTile label="Transactions" value={String(summary.transactionCount)} kind="count" />
            <StatTile label="Last statement" value={summary.lastSnapshotAt ? formatDate(summary.lastSnapshotAt, { locale, timeZone }) : 'None'} kind="count" />
          </>
        )}
      </div>

      {capital ? (
        <div className="mb-6 grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Where the money comes from" description="Every unit of the balance is attributed — never a simple start-vs-end comparison." />
            <CardBody>
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
                <dt className="text-ink-2">Deposits (your money in)</dt>
                <dd className="text-right"><Money value={capital.deposits.toFixed()} currency={account.currency} /></dd>
                <dt className="text-ink-2">Withdrawals (your money out)</dt>
                <dd className="text-right"><Money value={capital.withdrawals.negated().toFixed()} currency={account.currency} /></dd>
                <dt className="font-medium text-ink">Net capital you put in</dt>
                <dd className="text-right font-medium"><Money value={capital.netExternalCapital.toFixed()} currency={account.currency} /></dd>
                <dt className="mt-2 text-ink-2">Gross trading P&L</dt>
                <dd className="mt-2 text-right"><Money value={capital.realized.grossPnl.toFixed()} currency={account.currency} tone="pnl" /></dd>
                <dt className="text-ink-2">Commissions</dt>
                <dd className="text-right"><Money value={capital.realized.commissions.toFixed()} currency={account.currency} tone="pnl" /></dd>
                <dt className="text-ink-2">Swaps</dt>
                <dd className="text-right"><Money value={capital.realized.swaps.toFixed()} currency={account.currency} tone="pnl" /></dd>
                {!capital.realized.otherPerformance.isZero() ? (
                  <>
                    <dt className="text-ink-2">Other results (classified adjustments…)</dt>
                    <dd className="text-right"><Money value={capital.realized.otherPerformance.toFixed()} currency={account.currency} tone="pnl" /></dd>
                  </>
                ) : null}
                {!capital.realized.unexplained.isZero() ? (
                  <>
                    <dt className="text-warning">Unexplained differences</dt>
                    <dd className="text-right"><Money value={capital.realized.unexplained.toFixed()} currency={account.currency} tone="pnl" /></dd>
                  </>
                ) : null}
                <dt className="text-ink-2">Floating P&L (open positions)</dt>
                <dd className="flex items-center justify-end gap-1.5 text-right">
                  <QualityBadge quality={capital.unrealized.quality} compact />
                  <Money value={capital.unrealized.value?.toFixed() ?? null} currency={account.currency} tone="pnl" />
                </dd>
                {!capital.otherThirdParty.isZero() || !capital.bonus.convertedToCash.isZero() ? (
                  <>
                    <dt className="text-ink-2">Bonus converted to cash (not performance)</dt>
                    <dd className="text-right"><Money value={capital.bonus.convertedToCash.toFixed()} currency={account.currency} /></dd>
                  </>
                ) : null}
                <dt className="mt-2 border-t border-line pt-2 font-semibold text-ink">Your equity (excl. bonus)</dt>
                <dd className="mt-2 border-t border-line pt-2 text-right font-semibold">
                  <Money value={capital.personalEquity.value?.toFixed() ?? null} currency={account.currency} />
                </dd>
              </dl>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Returns" description="Different questions, different metrics — each one explained." />
            <CardBody className="grid grid-cols-2 gap-3">
              <StatTile label="Return on net capital" value={capital.performance.returnOnNetInvested.value?.toFixed() ?? null} kind="percent" tone="pnl" quality={capital.performance.returnOnNetInvested.quality} info="Net trading result ÷ (deposits − withdrawals). Intuitive, but distorted after large withdrawals." />
              <StatTile label="Time-weighted (TWR)" value={capital.performance.twr.value?.toFixed() ?? null} kind="percent" tone="pnl" quality={capital.performance.twr.quality} info="Chains the return of each period between deposits/withdrawals: measures your trading skill, independent of when you added or removed money." />
              <StatTile label="XIRR (annual)" value={capital.performance.xirr.value?.toFixed() ?? null} kind="percent" tone="pnl" quality={capital.performance.xirr.quality} info="The annual rate that makes all your deposits, withdrawals and today's equity consistent: your actual experience, including timing." />
              <StatTile label="Max P&L drawdown" value={capital.pnlDrawdown.max ? capital.pnlDrawdown.max.depth.negated().toFixed() : '0'} currency={account.currency} tone="pnl" info="Largest fall of the cumulative trading result from a peak. Withdrawals never count as drawdown." />
            </CardBody>
          </Card>
        </div>
      ) : null}

      {snapshots.length > 0 ? (
        <Card className="mb-6">
          <CardHeader title="Statements & reconciliation" description="Reported figures vs the ledger at the same moment. A difference means a missing or wrong entry — fix it or book an explicit adjustment." />
          <CardBody>
            <Table>
              <thead>
                <tr>
                  <Th>As of</Th>
                  <Th numeric>Reported balance</Th>
                  <Th numeric>Ledger balance</Th>
                  <Th numeric>Difference</Th>
                  <Th numeric className="hidden sm:table-cell">Equity / value</Th>
                  <Th className="w-10" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {snapshots.map((snap) => {
                  const ledger = ledgerBalanceAt(pc, id, snap.currency, snap.at);
                  const diff = snap.balance === null ? null : dec(snap.balance).minus(ledger.cash).toFixed();
                  return (
                    <Tr key={snap.id}>
                      <Td className="tabular text-ink-2">{formatDate(snap.at, { locale, timeZone, withTime: true })}</Td>
                      <Td numeric><Money value={snap.balance} currency={snap.currency} /></Td>
                      <Td numeric><Money value={ledger.cash} currency={snap.currency} /></Td>
                      <Td numeric>{diff === null ? '—' : diff === '0' ? <span className="text-positive">✓ reconciled</span> : <Money value={diff} currency={snap.currency} tone="pnl" />}</Td>
                      <Td numeric className="hidden sm:table-cell"><Money value={snap.equity ?? snap.marketValue} currency={snap.currency} /></Td>
                      <Td><DeleteSnapshotButton id={snap.id} /></Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Transactions" description={`${txs.total} entr${txs.total === 1 ? 'y' : 'ies'} · running balance in ${account.currency}`} />
        <CardBody className="px-0 sm:px-2">
          <TransactionTable rows={rows} options={options} showBalance />
        </CardBody>
      </Card>
      {summary.value.quality.issues.length ? <p className="mt-3 text-xs text-muted">Valuation notes: {summary.value.quality.issues.map((i) => i.message).join(' · ')}</p> : null}
    </>
  );
}
