import { Money } from '@/components/money';
import { EmptyState, PageHeader } from '@/components/page';
import { StatTile } from '@/components/stat-tile';
import { Breakdown, CompareStats } from '@/components/trading/breakdown';
import { TradingNav } from '@/components/trading/trading-nav';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { readContext } from '@/server/auth/dal';
import { loadPortfolio } from '@/server/queries/portfolio';
import { behaviorDTO, loadTrading, tradingOverview } from '@/server/queries/trading';
import { resolveTradingScope } from '@/server/queries/trading-scope';

export const metadata = { title: 'Trading analytics' };

function minutes(m: number | null): string {
  if (m === null) return '—';
  if (m < 60) return `${Math.round(m)} min`;
  if (m < 1440) return `${(m / 60).toFixed(1)} h`;
  return `${(m / 1440).toFixed(1)} d`;
}

export default async function TradingAnalyticsPage({ searchParams }: { searchParams: Promise<{ account?: string }> }) {
  const ctx = await readContext();
  const sp = await searchParams;
  const pc = await loadPortfolio(ctx.db);
  const scope = resolveTradingScope(pc, sp.account);
  if (!scope) return <EmptyState title="No trading account yet" />;
  const data = await loadTrading(ctx.db, scope.accountIds);
  const o = tradingOverview(pc, data, scope.accountIds, ctx.now);
  const b = behaviorDTO(pc, data, scope.accountIds);
  const cur = scope.currency;
  const st = o.stats;

  return (
    <>
      <PageHeader title="Analytics & behaviour" description="Statistics per closed trade idea, and the behavioural patterns behind them — measured from timing, sizes and prices, not just tags.">
        <TradingNav accounts={scope.accounts} selected={scope.selected} />
      </PageHeader>

      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        <StatTile label="Closed trades" value={String(st.count)} kind="count" footer={`${st.activeDays} active days`} />
        <StatTile label="Win rate (excl. BE)" value={st.winRateExBreakeven} kind="percent" />
        <StatTile label="Average win" value={st.avgWin} currency={cur} tone="pnl" />
        <StatTile label="Average loss" value={st.avgLoss} currency={cur} tone="pnl" />
        <StatTile label="Realised reward / risk" value={st.payoffRatio ? Number(st.payoffRatio).toFixed(2) : null} kind="count" info="Average win ÷ |average loss|." />
        <StatTile label="Trades per active day" value={st.tradesPerActiveDay ? Number(st.tradesPerActiveDay).toFixed(1) : null} kind="count" footer={st.tradesPerActiveWeek ? `${Number(st.tradesPerActiveWeek).toFixed(1)} per active week` : undefined} />
        <StatTile label="Largest win" value={st.largestWin} currency={cur} tone="pnl" />
        <StatTile label="Largest loss" value={st.largestLoss} currency={cur} tone="pnl" />
        <StatTile label="Max losing streak" value={String(st.maxConsecutiveLosses)} kind="count" footer={`best winning streak ${st.maxConsecutiveWins}`} />
        <StatTile label="Hold time: winners" value={minutes(st.avgHoldingMinutesWin)} kind="count" />
        <StatTile label="Hold time: losers" value={minutes(st.avgHoldingMinutesLoss)} kind="count" info="Holding losers much longer than winners is a classic sign of hoping instead of cutting." />
        <StatTile label="Commissions + swaps" value={String(Number(st.commission) + Number(st.swap))} currency={cur} tone="pnl" />
      </div>

      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="What happens after a loss?" description="Your next trade the same day, depending on the previous result." />
          <CardBody className="flex flex-col gap-3">
            <CompareStats
              currency={cur}
              items={[
                { label: 'First trade of the day', stats: b.sequence.firstOfDay },
                { label: 'After a win', stats: b.sequence.afterWin },
                { label: 'After a loss', stats: b.sequence.afterLoss },
              ]}
            />
            <CompareStats
              currency={cur}
              items={b.afterLossStreak.filter((s) => s.streak !== '0').map((s) => ({ label: `After ${s.streak} loss${s.streak === '1' ? '' : 'es'} in a row`, stats: s.stats }))}
            />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Revenge trading" description={`Trades opened within ${b.revenge.windowMinutes} min of a losing trade the same day.`} />
          <CardBody className="flex flex-col gap-3">
            <CompareStats
              currency={cur}
              items={[
                { label: 'Flagged trades', stats: b.revenge.stats, hint: `${b.revenge.sizeEscalations} with bigger size` },
                { label: 'All other trades', stats: b.revenge.others },
              ]}
            />
            <ul className="max-h-40 overflow-auto text-xs text-ink-2">
              {b.revenge.flagged.slice(0, 20).map((f) => (
                <li key={f.key} className="flex justify-between gap-2 border-b border-line py-1">
                  <span>{f.instrument} — {f.reason}</span>
                  <Money value={f.netPnl} currency={cur} tone="pnl" />
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Overtrading" description={`Your daily threshold is ${b.overtrading.threshold} trades (Settings).`} />
          <CardBody className="flex flex-col gap-3 text-sm text-ink-2">
            <p>
              Trades taken <strong>after</strong> your {b.overtrading.threshold}
              {b.overtrading.threshold === 1 ? 'st' : b.overtrading.threshold === 2 ? 'nd' : b.overtrading.threshold === 3 ? 'rd' : 'th'} trade of the day: <strong>{b.overtrading.tradesBeyondThreshold}</strong>, net{' '}
              <Money value={b.overtrading.netBeyondThreshold} currency={cur} tone="pnl" className="font-semibold" />.
            </p>
            <Breakdown title="Result by number of trades that day" currency={cur} rows={b.byTradesPerDay.map((x) => ({ key: `${x.bucket} trade${x.bucket === '1' ? '' : 's'} (${x.days} day${x.days === 1 ? '' : 's'})`, stats: x.stats }))} />
            <Breakdown title="Result by n-th trade of the day" currency={cur} rows={b.byIndexInDay.map((x) => ({ key: `trade #${x.index}`, stats: x.stats }))} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Exits & risk discipline" description="Needs stop / target / planned risk on your trades." />
          <CardBody>
            <dl className="grid grid-cols-[1fr_auto] gap-y-2 text-sm">
              <dt className="text-ink-2">Winners closed before 90 % of the target</dt>
              <dd className="text-right font-medium">{b.exits.earlyExits} / {b.exits.winnersWithTarget}</dd>
              <dt className="text-ink-2">Average share of target captured by winners</dt>
              <dd className="text-right font-medium">{b.exits.avgTargetCaptured ? `${Math.round(Number(b.exits.avgTargetCaptured) * 100)} %` : '—'}</dd>
              <dt className="text-ink-2">R left on the table by early exits</dt>
              <dd className="text-right font-medium">{b.exits.rLeftOnTable ? `${Number(b.exits.rLeftOnTable).toFixed(1)} R` : '—'}</dd>
              <dt className="text-ink-2">Losers held to the full stop</dt>
              <dd className="text-right font-medium">{b.exits.fullStopLosers} / {b.exits.losersWithStop}</dd>
              <dt className="text-ink-2">Losers cut before half the stop</dt>
              <dd className="text-right font-medium">{b.exits.cutEarlyLosers}</dd>
              <dt className="text-ink-2">Losses larger than the planned risk</dt>
              <dd className="text-right font-medium">{b.risk.exceeded} / {b.risk.losersWithPlannedRisk}</dd>
              <dt className="text-ink-2">Average loss ÷ planned risk</dt>
              <dd className="text-right font-medium">{b.risk.avgLossToPlannedRisk ? `${Number(b.risk.avgLossToPlannedRisk).toFixed(2)}×` : '—'}</dd>
              <dt className="text-ink-2">Days with direction flips on one instrument</dt>
              <dd className="text-right font-medium">{b.directionFlips.daysWithFlips}</dd>
            </dl>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Bias & the day after" />
          <CardBody className="flex flex-col gap-3">
            <CompareStats
              currency={cur}
              items={[
                { label: 'With your initial bias', stats: b.bias.withBias },
                { label: 'Against your initial bias', stats: b.bias.againstBias },
                { label: 'No bias recorded', stats: b.bias.noBias },
              ]}
            />
            <CompareStats
              currency={cur}
              items={[
                { label: 'Day after a losing day', stats: b.dayAfter.losingDay, hint: b.dayAfter.avgTradesAfterLosingDay ? `${Number(b.dayAfter.avgTradesAfterLosingDay).toFixed(1)} trades/day` : undefined },
                { label: 'Day after a winning day', stats: b.dayAfter.winningDay, hint: b.dayAfter.avgTradesAfterWinningDay ? `${Number(b.dayAfter.avgTradesAfterWinningDay).toFixed(1)} trades/day` : undefined },
              ]}
            />
          </CardBody>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Breakdown title="By hour opened" currency={cur} rows={b.byHour} />
        <Breakdown title="By weekday" currency={cur} rows={b.byWeekday} />
        <Breakdown title="By session" currency={cur} rows={b.bySession} />
        <Breakdown title="By strategy" currency={cur} rows={b.byStrategy} />
        <Breakdown title="Long vs short" currency={cur} rows={b.byDirection} />
        <Breakdown title="Signal vs own analysis" currency={cur} rows={b.bySignal} />
        <Breakdown title="By signal provider" currency={cur} rows={b.bySignalProvider} emptyText="No signal-based trades." />
        <Breakdown title="By tag" currency={cur} rows={b.byTag} />
        <Breakdown title="Followed the plan?" currency={cur} rows={b.byPlanAdherence} />
      </div>
    </>
  );
}
