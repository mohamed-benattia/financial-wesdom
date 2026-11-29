import 'server-only';
import {
  type BehaviorReport,
  type CapitalSummary,
  type IdeaInput,
  type PositionInput,
  type TradeStats,
  type TradeUnit,
  DIMENSIONS,
  analyzeBehavior,
  buildUnits,
  computeStats,
  convertUnits,
  dec,
  groupStats,
  monthOf,
  tradingCapital,
  tradingCalendar,
  scopeEffects,
  type LocalDate,
} from '@fcc/engine';
import { asc, eq, inArray, isNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { accounts, fills, instruments, positions, strategies, tags, tradeIdeaTags, tradeIdeas } from '../db/schema';
import type { PortfolioContext } from './portfolio';

export interface TradingData {
  positions: PositionInput[];
  ideas: IdeaInput[];
  instrumentSymbol: Map<string, string>;
  positionMeta: Map<string, { instrumentId: string; brokerTicket: string | null; notes: string | null; source: string }>;
  ideaMeta: Map<string, { thesis: string | null; review: string | null; executionRating: number | null; emotions: string | null; tagIds: string[]; strategyId: string | null }>;
}

/** Load the trade sub-ledger in engine format. */
export async function loadTrading(db: DbOrTx, accountIds?: string[]): Promise<TradingData> {
  const posRows = await db
    .select()
    .from(positions)
    .where(isNull(positions.deletedAt))
    .orderBy(asc(positions.createdAt));
  const scoped = accountIds ? posRows.filter((p) => accountIds.includes(p.accountId)) : posRows;
  const posIds = scoped.map((p) => p.id);
  const [fillRows, instRows, ideaRows, tagRows, ideaTagRows, strategyRows] = await Promise.all([
    posIds.length ? db.select().from(fills).where(inArray(fills.positionId, posIds)).orderBy(asc(fills.at)) : Promise.resolve([]),
    db.select().from(instruments),
    db.select().from(tradeIdeas).where(isNull(tradeIdeas.deletedAt)),
    db.select().from(tags),
    db.select().from(tradeIdeaTags),
    db.select().from(strategies),
  ]);
  const accountRows = await db.select({ id: accounts.id, currency: accounts.currency }).from(accounts);
  const currencyOf = new Map(accountRows.map((a) => [a.id, a.currency]));
  const symbolOf = new Map(instRows.map((i) => [i.id, i.symbol]));
  const tagName = new Map(tagRows.map((t) => [t.id, t.name]));
  const strategyName = new Map(strategyRows.map((s) => [s.id, s.name]));
  const fillsByPos = new Map<string, typeof fillRows>();
  for (const f of fillRows) fillsByPos.set(f.positionId, [...(fillsByPos.get(f.positionId) ?? []), f]);
  const tagsByIdea = new Map<string, string[]>();
  for (const it of ideaTagRows) tagsByIdea.set(it.ideaId, [...(tagsByIdea.get(it.ideaId) ?? []), it.tagId]);
  const d = (x: string | null) => (x === null ? null : dec(x));

  return {
    positions: scoped.map((p) => ({
      id: p.id,
      ideaId: p.ideaId,
      accountId: p.accountId,
      instrument: symbolOf.get(p.instrumentId) ?? '?',
      direction: p.direction as 'BUY' | 'SELL',
      currency: currencyOf.get(p.accountId) ?? 'EUR',
      stopLoss: d(p.stopLoss),
      takeProfit: d(p.takeProfit),
      closeReason: (p.closeReason as PositionInput['closeReason']) ?? null,
      fills: (fillsByPos.get(p.id) ?? []).map((f) => ({
        id: f.id,
        side: f.side as 'OPEN' | 'CLOSE',
        at: f.at,
        volume: dec(f.volume),
        price: dec(f.price),
        pnl: d(f.pnl),
        commission: d(f.commission),
        swap: d(f.swap),
      })),
    })),
    ideas: ideaRows.map((i) => ({
      id: i.id,
      instrument: i.instrumentId ? (symbolOf.get(i.instrumentId) ?? null) : null,
      direction: (i.direction as 'BUY' | 'SELL' | null) ?? null,
      bias: (i.bias as 'LONG' | 'SHORT' | 'NEUTRAL' | null) ?? null,
      plannedEntry: d(i.plannedEntry),
      plannedStop: d(i.plannedStop),
      plannedTarget: d(i.plannedTarget),
      plannedRisk: d(i.plannedRisk),
      signalSource: (i.signalSource as 'SIGNAL' | 'SELF' | null) ?? null,
      signalProvider: i.signalProvider,
      strategy: i.strategyId ? (strategyName.get(i.strategyId) ?? null) : null,
      session: i.session,
      tags: (tagsByIdea.get(i.id) ?? []).map((t) => tagName.get(t) ?? t),
      followedPlan: i.followedPlan,
      executionRating: i.executionRating,
    })),
    instrumentSymbol: symbolOf,
    positionMeta: new Map(scoped.map((p) => [p.id, { instrumentId: p.instrumentId, brokerTicket: p.brokerTicket, notes: p.notes, source: p.source }])),
    ideaMeta: new Map(ideaRows.map((i) => [i.id, { thesis: i.thesis, review: i.review, executionRating: i.executionRating, emotions: i.emotions, tagIds: tagsByIdea.get(i.id) ?? [], strategyId: i.strategyId }])),
  };
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

const s = (x: { toFixed: () => string } | null | undefined) => (x === null || x === undefined ? null : x.toFixed());

export interface UnitDTO {
  key: string;
  ideaId: string | null;
  positionIds: string[];
  accountIds: string[];
  instrument: string;
  direction: string;
  currency: string;
  openedAt: string;
  closedAt: string | null;
  status: string;
  outcome: string;
  volume: string;
  avgEntry: string | null;
  avgExit: string | null;
  grossPnl: string;
  commission: string;
  swap: string;
  netPnl: string;
  plannedRisk: string | null;
  rMultiple: string | null;
  holdingMinutes: number | null;
  closeFills: number;
  stopLoss: string | null;
  takeProfit: string | null;
  strategy: string | null;
  session: string | null;
  signalSource: string | null;
  signalProvider: string | null;
  bias: string | null;
  followedPlan: boolean | null;
  tags: string[];
  quality: TradeUnit['quality'];
}

export function unitDTO(u: TradeUnit): UnitDTO {
  return {
    key: u.key,
    ideaId: u.ideaId,
    positionIds: u.positionIds,
    accountIds: u.accountIds,
    instrument: u.instrument,
    direction: u.direction,
    currency: u.currency,
    openedAt: u.openedAt.toISOString(),
    closedAt: u.closedAt?.toISOString() ?? null,
    status: u.status,
    outcome: u.outcome,
    volume: u.volumeOpened.toFixed(),
    avgEntry: s(u.avgEntry),
    avgExit: s(u.avgExit),
    grossPnl: u.grossPnl.toFixed(),
    commission: u.commission.toFixed(),
    swap: u.swap.toFixed(),
    netPnl: u.netPnl.toFixed(),
    plannedRisk: s(u.plannedRisk),
    rMultiple: s(u.rMultiple),
    holdingMinutes: u.holdingMinutes,
    closeFills: u.closeFills,
    stopLoss: s(u.stopLoss),
    takeProfit: s(u.takeProfit),
    strategy: u.strategy,
    session: u.session,
    signalSource: u.signalSource,
    signalProvider: u.signalProvider,
    bias: u.bias,
    followedPlan: u.followedPlan,
    tags: u.tags,
    quality: u.quality,
  };
}

export type StatsDTO = Omit<TradeStats, 'winRate' | 'winRateExBreakeven' | 'grossPnl' | 'commission' | 'swap' | 'netPnl' | 'grossProfit' | 'grossLoss' | 'profitFactor' | 'avgWin' | 'avgLoss' | 'payoffRatio' | 'expectancy' | 'expectancyR' | 'largestWin' | 'largestLoss' | 'tradesPerActiveDay' | 'tradesPerActiveWeek' | 'firstAt' | 'lastAt'> & {
  winRate: string | null;
  winRateExBreakeven: string | null;
  grossPnl: string;
  commission: string;
  swap: string;
  netPnl: string;
  grossProfit: string;
  grossLoss: string;
  profitFactor: string | null;
  avgWin: string | null;
  avgLoss: string | null;
  payoffRatio: string | null;
  expectancy: string | null;
  expectancyR: string | null;
  largestWin: string | null;
  largestLoss: string | null;
  tradesPerActiveDay: string | null;
  tradesPerActiveWeek: string | null;
  firstAt: string | null;
  lastAt: string | null;
};

export function statsDTO(t: TradeStats): StatsDTO {
  return {
    ...t,
    winRate: s(t.winRate),
    winRateExBreakeven: s(t.winRateExBreakeven),
    grossPnl: t.grossPnl.toFixed(),
    commission: t.commission.toFixed(),
    swap: t.swap.toFixed(),
    netPnl: t.netPnl.toFixed(),
    grossProfit: t.grossProfit.toFixed(),
    grossLoss: t.grossLoss.toFixed(),
    profitFactor: s(t.profitFactor),
    avgWin: s(t.avgWin),
    avgLoss: s(t.avgLoss),
    payoffRatio: s(t.payoffRatio),
    expectancy: s(t.expectancy),
    expectancyR: s(t.expectancyR),
    largestWin: s(t.largestWin),
    largestLoss: s(t.largestLoss),
    tradesPerActiveDay: s(t.tradesPerActiveDay),
    tradesPerActiveWeek: s(t.tradesPerActiveWeek),
    firstAt: t.firstAt?.toISOString() ?? null,
    lastAt: t.lastAt?.toISOString() ?? null,
  };
}

export interface CapitalDTO {
  currency: string;
  deposits: string;
  withdrawals: string;
  netExternalCapital: string;
  bonus: { received: string; removed: string; convertedToCash: string; current: string };
  realized: { grossPnl: string; commissions: string; swaps: string; otherPerformance: string; unexplained: string; net: string };
  unrealized: { value: string | null; quality: CapitalSummary['quality'] };
  balance: string;
  personalEquity: { value: string | null; quality: CapitalSummary['quality'] };
  equity: { value: string | null; quality: CapitalSummary['quality'] };
  netTradingPerformance: { value: string | null; quality: CapitalSummary['quality'] };
  returnOnNetInvested: { value: string | null; quality: CapitalSummary['quality'] };
  twr: { value: string | null; quality: CapitalSummary['quality'] };
  xirr: { value: string | null; quality: CapitalSummary['quality'] };
  maxDrawdown: string | null;
  currentDrawdown: string | null;
  peakBalance: string;
  peakAt: string | null;
  sincePeak: { tradingResult: string; deposits: string; withdrawals: string; thirdParty: string };
  series: Array<{ at: string; balance: string; credit: string; netCapital: string; cumulativeRealized: string; kind: string }>;
  quality: CapitalSummary['quality'];
}

export function capitalDTO(c: CapitalSummary): CapitalDTO {
  const val = (x: { value: { toFixed: () => string } | null; quality: CapitalSummary['quality'] }) => ({ value: s(x.value), quality: x.quality });
  return {
    currency: c.currency,
    deposits: c.deposits.toFixed(),
    withdrawals: c.withdrawals.toFixed(),
    netExternalCapital: c.netExternalCapital.toFixed(),
    bonus: { received: c.bonus.received.toFixed(), removed: c.bonus.removed.toFixed(), convertedToCash: c.bonus.convertedToCash.toFixed(), current: c.bonus.current.toFixed() },
    realized: {
      grossPnl: c.realized.grossPnl.toFixed(),
      commissions: c.realized.commissions.toFixed(),
      swaps: c.realized.swaps.toFixed(),
      otherPerformance: c.realized.otherPerformance.toFixed(),
      unexplained: c.realized.unexplained.toFixed(),
      net: c.realized.net.toFixed(),
    },
    unrealized: val(c.unrealized),
    balance: c.balance.toFixed(),
    personalEquity: val(c.personalEquity),
    equity: val(c.equity),
    netTradingPerformance: val(c.netTradingPerformance),
    returnOnNetInvested: val(c.performance.returnOnNetInvested),
    twr: val(c.performance.twr),
    xirr: val(c.performance.xirr),
    maxDrawdown: c.pnlDrawdown.max ? c.pnlDrawdown.max.depth.toFixed() : null,
    currentDrawdown: c.pnlDrawdown.current ? c.pnlDrawdown.current.depth.toFixed() : null,
    peakBalance: c.sincePeak.peakBalance.toFixed(),
    peakAt: c.sincePeak.peakAt?.toISOString() ?? null,
    sincePeak: {
      tradingResult: c.sincePeak.tradingResult.toFixed(),
      deposits: c.sincePeak.deposits.toFixed(),
      withdrawals: c.sincePeak.withdrawals.toFixed(),
      thirdParty: c.sincePeak.thirdParty.toFixed(),
    },
    series: c.series.map((p) => ({
      at: p.at.toISOString(),
      balance: p.balance.toFixed(),
      credit: p.credit.toFixed(),
      netCapital: p.netExternalCapital.plus(p.cumulativeThirdParty).toFixed(),
      cumulativeRealized: p.cumulativeRealized.toFixed(),
      kind: p.kind,
    })),
    quality: c.quality,
  };
}

// ---------------------------------------------------------------------------
// Overview for one trading account (or all trading accounts sharing a currency)
// ---------------------------------------------------------------------------

export interface TradingOverview {
  scope: { accountIds: string[]; currency: string; label: string };
  capital: CapitalDTO;
  stats: StatsDTO;
  units: UnitDTO[];
  byInstrument: Array<{ key: string; stats: StatsDTO }>;
  byMonth: Array<{ key: string; stats: StatsDTO }>;
}

export function tradingOverview(pc: PortfolioContext, data: TradingData, accountIds: string[], now: Date, mode: 'IDEA' | 'EXECUTION' = 'IDEA'): TradingOverview {
  const accs = pc.infos.filter((a) => accountIds.includes(a.id));
  const currency = accs[0]?.currency ?? pc.settings.baseCurrency;
  const tz = pc.settings.timeZone;
  const capital = tradingCapital({
    accountIds,
    transactions: pc.ledger,
    snapshots: pc.snapshots,
    currency,
    baseCurrency: pc.settings.baseCurrency,
    fx: pc.fx,
    timeZone: tz,
    asOf: now,
    openPositionsAt: (at) => {
      const states = accountIds.map((id) => pc.openPositionsAt(id, at));
      if (states.some((x) => x === true)) return true;
      if (states.every((x) => x === false)) return false;
      return null;
    },
    snapshotStaleAfterDays: pc.settings.staleness.snapshotDays,
  });
  let units = buildUnits(
    data.positions.filter((p) => accountIds.includes(p.accountId)),
    data.ideas,
    { mode, breakEvenAmount: dec(pc.settings.trading.breakEvenAmount) },
  );
  if (new Set(units.map((u) => u.currency)).size > 1) units = convertUnits(units, pc.fx, pc.settings.baseCurrency, tz);
  const opts = { timeZone: tz };
  return {
    scope: { accountIds, currency, label: accs.map((a) => a.name).join(', ') },
    capital: capitalDTO(capital),
    stats: statsDTO(computeStats(units, opts)),
    units: units.map(unitDTO).reverse(),
    byInstrument: groupStats(units, DIMENSIONS.instrument, opts).map((g) => ({ key: g.key, stats: statsDTO(g.stats) })),
    byMonth: groupStats(units, monthOf(tz), opts)
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .map((g) => ({ key: g.key, stats: statsDTO(g.stats) })),
  };
}

export interface BehaviorDTO {
  sequence: Record<'firstOfDay' | 'afterWin' | 'afterLoss' | 'afterBreakeven', StatsDTO>;
  afterLossStreak: Array<{ streak: string; stats: StatsDTO }>;
  byIndexInDay: Array<{ index: string; stats: StatsDTO }>;
  byTradesPerDay: Array<{ bucket: string; days: number; avgDailyNet: string | null; stats: StatsDTO }>;
  overtrading: { threshold: number; days: Array<{ date: string; trades: number; net: string }>; tradesBeyondThreshold: number; netBeyondThreshold: string };
  revenge: { windowMinutes: number; flagged: Array<{ key: string; reason: string; netPnl: string; openedAt: string; instrument: string }>; stats: StatsDTO; others: StatsDTO; sizeEscalations: number };
  dayAfter: { losingDay: StatsDTO; winningDay: StatsDTO; avgTradesAfterLosingDay: string | null; avgTradesAfterWinningDay: string | null };
  bias: { withBias: StatsDTO; againstBias: StatsDTO; noBias: StatsDTO };
  directionFlips: { days: Array<{ date: string; instrument: string; flips: number }>; daysWithFlips: number };
  exits: { winnersWithTarget: number; earlyExits: number; avgTargetCaptured: string | null; rLeftOnTable: string | null; losersWithStop: number; fullStopLosers: number; cutEarlyLosers: number; avgStopUsed: string | null };
  risk: { losersWithPlannedRisk: number; exceeded: number; avgLossToPlannedRisk: string | null };
  byHour: Array<{ key: string; stats: StatsDTO }>;
  byWeekday: Array<{ key: string; stats: StatsDTO }>;
  bySession: Array<{ key: string; stats: StatsDTO }>;
  bySignal: Array<{ key: string; stats: StatsDTO }>;
  bySignalProvider: Array<{ key: string; stats: StatsDTO }>;
  byTag: Array<{ key: string; stats: StatsDTO }>;
  byPlanAdherence: Array<{ key: string; stats: StatsDTO }>;
  byStrategy: Array<{ key: string; stats: StatsDTO }>;
  byDirection: Array<{ key: string; stats: StatsDTO }>;
}

export function behaviorDTO(pc: PortfolioContext, data: TradingData, accountIds: string[], mode: 'IDEA' | 'EXECUTION' = 'IDEA'): BehaviorDTO {
  const tz = pc.settings.timeZone;
  let units = buildUnits(
    data.positions.filter((p) => accountIds.includes(p.accountId)),
    data.ideas,
    { mode, breakEvenAmount: dec(pc.settings.trading.breakEvenAmount) },
  );
  if (new Set(units.map((u) => u.currency)).size > 1) units = convertUnits(units, pc.fx, pc.settings.baseCurrency, tz);
  const r: BehaviorReport = analyzeBehavior(units, {
    timeZone: tz,
    overtradingThreshold: pc.settings.trading.overtradingThreshold,
    revengeWindowMinutes: pc.settings.trading.revengeWindowMinutes,
  });
  const g = (list: Array<{ key: string; stats: TradeStats }>) => list.map((x) => ({ key: x.key, stats: statsDTO(x.stats) }));
  const opts = { timeZone: tz };
  return {
    sequence: { firstOfDay: statsDTO(r.sequence.firstOfDay), afterWin: statsDTO(r.sequence.afterWin), afterLoss: statsDTO(r.sequence.afterLoss), afterBreakeven: statsDTO(r.sequence.afterBreakeven) },
    afterLossStreak: r.afterLossStreak.map((x) => ({ streak: x.streak, stats: statsDTO(x.stats) })),
    byIndexInDay: r.byIndexInDay.map((x) => ({ index: x.index, stats: statsDTO(x.stats) })),
    byTradesPerDay: r.byTradesPerDay.map((x) => ({ bucket: x.bucket, days: x.days, avgDailyNet: s(x.avgDailyNet), stats: statsDTO(x.stats) })),
    overtrading: { threshold: r.overtrading.threshold, days: r.overtrading.days.map((x) => ({ date: x.date, trades: x.trades, net: x.net.toFixed() })), tradesBeyondThreshold: r.overtrading.tradesBeyondThreshold, netBeyondThreshold: r.overtrading.netBeyondThreshold.toFixed() },
    revenge: {
      windowMinutes: r.revenge.windowMinutes,
      flagged: r.revenge.flagged.map((f) => ({ key: f.unit.key, reason: f.reason, netPnl: f.unit.netPnl.toFixed(), openedAt: f.unit.openedAt.toISOString(), instrument: f.unit.instrument })),
      stats: statsDTO(r.revenge.stats),
      others: statsDTO(r.revenge.others),
      sizeEscalations: r.revenge.sizeEscalations,
    },
    dayAfter: { losingDay: statsDTO(r.dayAfter.losingDay), winningDay: statsDTO(r.dayAfter.winningDay), avgTradesAfterLosingDay: s(r.dayAfter.avgTradesAfterLosingDay), avgTradesAfterWinningDay: s(r.dayAfter.avgTradesAfterWinningDay) },
    bias: { withBias: statsDTO(r.bias.withBias), againstBias: statsDTO(r.bias.againstBias), noBias: statsDTO(r.bias.noBias) },
    directionFlips: r.directionFlips,
    exits: {
      winnersWithTarget: r.exits.winnersWithTarget,
      earlyExits: r.exits.earlyExits.length,
      avgTargetCaptured: s(r.exits.avgTargetCaptured),
      rLeftOnTable: s(r.exits.rLeftOnTable),
      losersWithStop: r.exits.losersWithStop,
      fullStopLosers: r.exits.fullStopLosers.length,
      cutEarlyLosers: r.exits.cutEarlyLosers,
      avgStopUsed: s(r.exits.avgStopUsed),
    },
    risk: { losersWithPlannedRisk: r.risk.losersWithPlannedRisk, exceeded: r.risk.exceeded.length, avgLossToPlannedRisk: s(r.risk.avgLossToPlannedRisk) },
    byHour: g(r.byHour),
    byWeekday: g(r.byWeekday),
    bySession: g(r.bySession),
    bySignal: g(r.bySignal),
    bySignalProvider: g(r.bySignalProvider),
    byTag: g(r.byTag),
    byPlanAdherence: g(r.byPlanAdherence),
    byStrategy: g(groupStats(units, DIMENSIONS.strategy, opts)),
    byDirection: g(groupStats(units, DIMENSIONS.direction, opts)),
  };
}

export interface CalendarDTO {
  days: Array<{ date: string; tradesClosed: number; closingFills: number; wins: number; losses: number; breakevens: number; winRate: string | null; netPnl: string; deposits: string; withdrawals: string; thirdParty: string; notes: string[] }>;
  weeks: Array<{ week: string; netPnl: string; tradesClosed: number }>;
  totals: { netPnl: string; tradesClosed: number; greenDays: number; redDays: number; flatDays: number };
  currency: string;
}

export function calendarDTO(pc: PortfolioContext, data: TradingData, accountIds: string[], from: LocalDate, to: LocalDate, notes: Array<{ date: LocalDate; text: string }> = []): CalendarDTO {
  const tz = pc.settings.timeZone;
  const scopePositions = data.positions.filter((p) => accountIds.includes(p.accountId));
  const units = buildUnits(scopePositions, data.ideas, { breakEvenAmount: dec(pc.settings.trading.breakEvenAmount) });
  const currency = pc.infos.find((a) => accountIds.includes(a.id))?.currency ?? pc.settings.baseCurrency;
  const cal = tradingCalendar({
    units,
    positions: scopePositions,
    effects: scopeEffects(pc.ledger, new Set(accountIds), { baseCurrency: pc.settings.baseCurrency }),
    timeZone: tz,
    from,
    to,
    currency,
    notes,
  });
  return {
    currency,
    days: cal.days.map((d) => ({
      date: d.date,
      tradesClosed: d.tradesClosed,
      closingFills: d.closingFills,
      wins: d.wins,
      losses: d.losses,
      breakevens: d.breakevens,
      winRate: s(d.winRate),
      netPnl: d.netPnl.toFixed(),
      deposits: d.deposits.toFixed(),
      withdrawals: d.withdrawals.toFixed(),
      thirdParty: d.thirdParty.toFixed(),
      notes: d.notes,
    })),
    weeks: cal.weeks.map((w) => ({ week: w.week, netPnl: w.netPnl.toFixed(), tradesClosed: w.tradesClosed })),
    totals: { netPnl: cal.totals.netPnl.toFixed(), tradesClosed: cal.totals.tradesClosed, greenDays: cal.totals.greenDays, redDays: cal.totals.redDays, flatDays: cal.totals.flatDays },
  };
}

/** Raw position + fills for the edit form. */
export async function positionForEdit(db: DbOrTx, id: string) {
  const [p] = await db.select().from(positions).where(eq(positions.id, id));
  if (!p || p.deletedAt) return null;
  const f = await db.select().from(fills).where(eq(fills.positionId, id)).orderBy(asc(fills.at));
  const idea = p.ideaId ? (await db.select().from(tradeIdeas).where(eq(tradeIdeas.id, p.ideaId)))[0] ?? null : null;
  const ideaTags = p.ideaId ? (await db.select().from(tradeIdeaTags).where(eq(tradeIdeaTags.ideaId, p.ideaId))).map((t) => t.tagId) : [];
  return { position: p, fills: f, idea, ideaTags };
}
