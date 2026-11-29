import Link from 'next/link';
import { CapitalChart, CumulativePnlChart } from '@/components/charts/capital-chart';
import { Money, Pct } from '@/components/money';
import { EmptyState, PageHeader } from '@/components/page';
import { StatTile } from '@/components/stat-tile';
import { TradeDialog } from '@/components/trading/trade-form';
import { TradeList } from '@/components/trading/trade-list';
import { TradingNav } from '@/components/trading/trading-nav';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { formatDate, formatMonth } from '@/lib/format';
import { readContext } from '@/server/auth/dal';
import { loadPortfolio } from '@/server/queries/portfolio';
import { loadTrading, tradingOverview } from '@/server/queries/trading';
import { loadTradingOptions } from '@/server/queries/trading-options';
import { resolveTradingScope } from '@/server/queries/trading-scope';

export const metadata = { title: 'Trading' };

export default async function TradingPage({ searchParams }: { searchParams: Promise<{ account?: string; mode?: string }> }) {
  const ctx = await readContext();
  const sp = await searchParams;
  const pc = await loadPortfolio(ctx.db);
  const scope = resolveTradingScope(pc, sp.account);
  const options = await loadTradingOptions(ctx.db);
  if (!scope) {
    return (
      <>
        <PageHeader title="Trading" />
        <EmptyState title="No trading account yet" action={<Link href="/accounts" className="text-sm text-accent underline">Create a CFD / trading account</Link>}>
          Trading accounts track deposits, withdrawals, bonus credit, trades and capital separately from your savings and long-term investments.
        </EmptyState>
      </>
    );
  }
  const mode = sp.mode === 'EXECUTION' ? 'EXECUTION' : 'IDEA';
  const data = await loadTrading(ctx.db, scope.accountIds);
  const o = tradingOverview(pc, data, scope.accountIds, ctx.now, mode);
  const { locale, timeZone } = pc.settings;
  const c = o.capital;
  const cur = scope.currency;

  return (
    <>
      <PageHeader title="Trading" description="Cash-flow-adjusted: deposits, withdrawals and bonuses are separated from what trading actually earned or lost." actions={<TradeDialog options={options} />}>
        <TradingNav accounts={scope.accounts} selected={scope.selected} />
      </PageHeader>

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Net capital you put in" value={c.netExternalCapital} currency={cur} info="Deposits − withdrawals (incl. opening balances). Your own money at risk." footer={<>in <Money value={c.deposits} currency={cur} /> · out <Money value={c.withdrawals} currency={cur} /></>} />
        <StatTile label="Net trading result" value={c.netTradingPerformance.value} currency={cur} tone="pnl" quality={c.netTradingPerformance.quality} info="Realised P&L + commissions + swaps + floating P&L. Never includes deposits, withdrawals or bonus." />
        <StatTile label="Your equity (excl. bonus)" value={c.personalEquity.value} currency={cur} quality={c.personalEquity.quality} footer={c.bonus.current !== '0' ? <>+ bonus credit <Money value={c.bonus.current} currency={cur} /> (not yours)</> : undefined} />
        <StatTile label="Return on net capital" value={c.returnOnNetInvested.value} kind="percent" tone="pnl" quality={c.returnOnNetInvested.quality} info="Net trading result ÷ net capital put in." footer={<>TWR <Pct value={c.twr.value} tone="pnl" /> · XIRR <Pct value={c.xirr.value} tone="pnl" /></>} />
        <StatTile label="Win rate" value={o.stats.winRate} kind="percent" info={`Winning ${mode === 'IDEA' ? 'decisions' : 'executions'} ÷ closed ${mode === 'IDEA' ? 'decisions' : 'executions'} (break-evens count in the denominator).`} footer={<>{o.stats.wins}W · {o.stats.losses}L · {o.stats.breakevens}BE · {o.stats.open} open</>} />
        <StatTile label="Profit factor" value={o.stats.profitFactor ? Number(o.stats.profitFactor).toFixed(2) : o.stats.count ? '∞ (no losses)' : null} kind="count" info="Gross profit ÷ gross loss. Above 1 means winners outweigh losers." />
        <StatTile label="Expectancy per trade" value={o.stats.expectancy} currency={cur} tone="pnl" info="Average net result per closed trade." footer={o.stats.expectancyR ? <>≈ {Number(o.stats.expectancyR).toFixed(2)} R per trade</> : undefined} />
        <StatTile label="Max drawdown (result)" value={c.maxDrawdown ? `-${c.maxDrawdown}` : '0'} currency={cur} tone="pnl" info="Largest fall of the cumulative trading result from a peak. Withdrawals never count." />
      </div>

      <div className="mb-4 flex items-center justify-end gap-2 text-xs text-muted">
        Analysis unit:
        <Link href={`/trading?account=${scope.selected}&mode=IDEA`} className={mode === 'IDEA' ? 'font-semibold text-ink' : 'underline'}>trade ideas</Link>·
        <Link href={`/trading?account=${scope.selected}&mode=EXECUTION`} className={mode === 'EXECUTION' ? 'font-semibold text-ink' : 'underline'}>executions</Link>
      </div>

      <div className="mb-6 grid gap-4 xl:grid-cols-2">
        <CapitalChart series={c.series} currency={cur} />
        <CumulativePnlChart series={c.series} currency={cur} />
      </div>

      {c.peakAt && c.peakBalance !== c.balance ? (
        <Card className="mb-6">
          <CardBody className="text-sm text-ink-2">
            Since your highest balance of <Money value={c.peakBalance} currency={cur} className="font-semibold text-ink" /> on {formatDate(c.peakAt, { locale, timeZone })}: trading{' '}
            <Money value={c.sincePeak.tradingResult} currency={cur} tone="pnl" />, withdrawals <Money value={c.sincePeak.withdrawals === '0' ? '0' : `-${c.sincePeak.withdrawals}`} currency={cur} />, deposits <Money value={c.sincePeak.deposits} currency={cur} />.
          </CardBody>
        </Card>
      ) : null}

      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="By month" />
          <CardBody className="px-2">
            <Table>
              <thead>
                <tr>
                  <Th>Month</Th>
                  <Th numeric>Trades</Th>
                  <Th numeric>Win rate</Th>
                  <Th numeric>Net</Th>
                </tr>
              </thead>
              <tbody>
                {o.byMonth.map((m) => (
                  <Tr key={m.key}>
                    <Td className="capitalize">{formatMonth(m.key, locale)}</Td>
                    <Td numeric>{m.stats.count}</Td>
                    <Td numeric><Pct value={m.stats.winRate} /></Td>
                    <Td numeric><Money value={m.stats.netPnl} currency={cur} tone="pnl" /></Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="By instrument" />
          <CardBody className="px-2">
            <Table>
              <thead>
                <tr>
                  <Th>Instrument</Th>
                  <Th numeric>Trades</Th>
                  <Th numeric>Win rate</Th>
                  <Th numeric>Net</Th>
                </tr>
              </thead>
              <tbody>
                {o.byInstrument.map((m) => (
                  <Tr key={m.key}>
                    <Td>{m.key}</Td>
                    <Td numeric>{m.stats.count}</Td>
                    <Td numeric><Pct value={m.stats.winRate} /></Td>
                    <Td numeric><Money value={m.stats.netPnl} currency={cur} tone="pnl" /></Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader title="Journal" description={`${o.units.length} ${mode === 'IDEA' ? 'trade ideas' : 'executions'}`} />
        <CardBody className="px-0 sm:px-2">
          <TradeList units={o.units} options={options} />
        </CardBody>
      </Card>
    </>
  );
}
