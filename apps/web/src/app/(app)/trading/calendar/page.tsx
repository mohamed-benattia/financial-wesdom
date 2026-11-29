import { addMonthsToKey, isMonthKey, localDateOf, monthEnd, monthStart } from '@fcc/engine';
import { and, gte, isNull, lte } from 'drizzle-orm';
import { EmptyState, PageHeader } from '@/components/page';
import { CalendarGrid } from '@/components/trading/calendar-grid';
import { TradeDialog } from '@/components/trading/trade-form';
import { TradingNav } from '@/components/trading/trading-nav';
import { readContext } from '@/server/auth/dal';
import { journalEntries } from '@/server/db/schema';
import { loadPortfolio } from '@/server/queries/portfolio';
import { calendarDTO, loadTrading, tradingOverview } from '@/server/queries/trading';
import { loadTradingOptions } from '@/server/queries/trading-options';
import { resolveTradingScope } from '@/server/queries/trading-scope';

export const metadata = { title: 'Trading calendar' };

export default async function TradingCalendarPage({ searchParams }: { searchParams: Promise<{ account?: string; month?: string }> }) {
  const ctx = await readContext();
  const sp = await searchParams;
  const pc = await loadPortfolio(ctx.db);
  const scope = resolveTradingScope(pc, sp.account);
  if (!scope) return <EmptyState title="No trading account yet" />;
  const month = sp.month && isMonthKey(sp.month) ? sp.month : localDateOf(ctx.now, pc.settings.timeZone).slice(0, 7);
  const [data, options, notes] = await Promise.all([
    loadTrading(ctx.db, scope.accountIds),
    loadTradingOptions(ctx.db),
    ctx.db.select().from(journalEntries).where(and(isNull(journalEntries.deletedAt), gte(journalEntries.date, monthStart(month)), lte(journalEntries.date, monthEnd(month)))),
  ]);
  const calendar = calendarDTO(pc, data, scope.accountIds, monthStart(month), monthEnd(month), notes.map((n) => ({ date: n.date, text: n.title ?? n.body ?? '' })));
  const units = tradingOverview(pc, data, scope.accountIds, ctx.now).units;
  const href = (m: string) => `/trading/calendar?account=${scope.selected}&month=${m}`;
  return (
    <>
      <PageHeader title="Trading calendar" actions={<TradeDialog options={options} />}>
        <TradingNav accounts={scope.accounts} selected={scope.selected} />
      </PageHeader>
      <CalendarGrid calendar={calendar} month={month} prevHref={href(addMonthsToKey(month, -1))} nextHref={href(addMonthsToKey(month, 1))} units={units} />
    </>
  );
}
