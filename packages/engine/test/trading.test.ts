import { describe, expect, it } from 'vitest';
import { ZERO, dec } from '../src/core/decimal';
import { FxTable } from '../src/fx/fx-table';
import * as f from '../src/ledger/factories';
import { scopeEffects } from '../src/ledger/flows';
import type { LedgerTransaction } from '../src/ledger/types';
import { analyzeBehavior } from '../src/trading/behavior';
import { tradingCalendar } from '../src/trading/calendar';
import { tradingCapital } from '../src/trading/capital';
import { DIMENSIONS, computeStats, groupStats } from '../src/trading/stats';
import type { Direction, FillInput, IdeaInput, PositionInput } from '../src/trading/types';
import { buildUnits, cfdPnl, checkReportedPnl, riskToStop } from '../src/trading/units';
import { CAT, at, d, expectClose, expectDec } from './helpers';

const TZ = 'Europe/Paris';
const ACC = 'acc-cfd';

let fillSeq = 0;
const open = (iso: string, volume: string | number, price: string | number, commission: string | number = 0): FillInput => ({
  id: `f${++fillSeq}`,
  side: 'OPEN',
  at: at(iso),
  volume: d(volume),
  price: d(price),
  commission: d(commission),
});
const close = (iso: string, volume: string | number, price: string | number, pnl: string | number, commission: string | number = 0, swap: string | number = 0): FillInput => ({
  id: `f${++fillSeq}`,
  side: 'CLOSE',
  at: at(iso),
  volume: d(volume),
  price: d(price),
  pnl: d(pnl),
  commission: d(commission),
  swap: d(swap),
});
const pos = (id: string, direction: Direction, fills: FillInput[], extra: Partial<PositionInput> = {}): PositionInput => ({
  id,
  ideaId: null,
  accountId: ACC,
  instrument: 'XAUUSD',
  direction,
  currency: 'USD',
  fills,
  ...extra,
});

/** Simple closed trade with one open and one close fill. */
const trade = (id: string, direction: Direction, openIso: string, closeIso: string, pnl: number, extra: Partial<PositionInput> = {}, volume = 0.1): PositionInput =>
  pos(id, direction, [open(openIso, volume, 2000), close(closeIso, volume, direction === 'BUY' ? 2000 + pnl / (volume * 100) : 2000 - pnl / (volume * 100), pnl)], extra);

describe('decision units (trade ideas vs executions)', () => {
  // One idea: two positions scaled in, closed in three partial closes.
  const idea: IdeaInput = { id: 'idea-1', instrument: 'XAUUSD', direction: 'BUY', plannedEntry: d(2000), plannedStop: d(1990), plannedTarget: d(2030), plannedRisk: d(200), bias: 'LONG', signalSource: 'SELF', strategy: 'Breakout', tags: ['Followed the plan'] };
  const p1 = pos('p1', 'BUY', [open('2026-11-02T09:00:00Z', '0.10', 2000, '-0.70'), close('2026-11-02T10:00:00Z', '0.05', 2010, 50, '-0.35'), close('2026-11-02T11:00:00Z', '0.05', 2020, 100, '-0.35')], { ideaId: 'idea-1', stopLoss: d(1990), takeProfit: d(2030) });
  const p2 = pos('p2', 'BUY', [open('2026-11-02T09:30:00Z', '0.10', 2004), close('2026-11-03T08:00:00Z', '0.10', 2000, -40, 0, '-1.20')], { ideaId: 'idea-1' });

  it('groups positions of one idea into a single decision judged on its total', () => {
    const units = buildUnits([p1, p2], [idea]);
    expect(units).toHaveLength(1);
    const u = units[0]!;
    expectDec(u.grossPnl, 110);
    expectDec(u.commission, '-1.4');
    expectDec(u.swap, '-1.2');
    expectDec(u.netPnl, '107.4');
    expect(u.outcome).toBe('WIN');
    expect(u.closeFills).toBe(3);
    expectDec(u.avgEntry, 2002);
    expectDec(u.avgExit, '2007.5'); // (0.05×2010 + 0.05×2020 + 0.10×2000) / 0.2
    expectDec(u.rMultiple, '0.537');
    expect(u.closedAt!.toISOString()).toBe('2026-11-03T08:00:00.000Z');
    expect(u.holdingMinutes).toBe(23 * 60);
    expect(u.tags).toEqual(['Followed the plan']);
  });

  it('execution mode analyses each position separately', () => {
    const units = buildUnits([p1, p2], [idea], { mode: 'EXECUTION' });
    expect(units.map((u) => u.outcome)).toEqual(['WIN', 'LOSS']);
    // idea metadata is still attached
    expect(units[1]!.strategy).toBe('Breakout');
  });

  it('a partially closed position is still OPEN and excluded from stats', () => {
    const partial = pos('p3', 'SELL', [open('2026-11-04T09:00:00Z', 1, 2000), close('2026-11-04T09:10:00Z', '0.5', 1995, 250)]);
    const [u] = buildUnits([partial], []);
    expect(u!.status).toBe('OPEN');
    expect(u!.outcome).toBe('OPEN');
    expect(computeStats([u!], { timeZone: TZ }).count).toBe(0);
  });

  it('break-even thresholds (amount and R)', () => {
    const be = trade('be', 'BUY', '2026-11-05T09:00:00Z', '2026-11-05T09:30:00Z', 0.5);
    expect(buildUnits([be], [])[0]!.outcome).toBe('WIN');
    expect(buildUnits([be], [], { breakEvenAmount: d(1) })[0]!.outcome).toBe('BREAKEVEN');
    const withRisk = { ...be, ideaId: 'i' };
    expect(buildUnits([withRisk], [{ id: 'i', plannedRisk: d(100) }], { breakEvenR: d('0.05') })[0]!.outcome).toBe('BREAKEVEN');
  });

  it('flags a closing fill without reported P&L', () => {
    const bad = pos('bad', 'BUY', [open('2026-11-05T09:00:00Z', 1, 2000), { id: 'x', side: 'CLOSE', at: at('2026-11-05T10:00:00Z'), volume: d(1), price: d(2001) }]);
    expect(buildUnits([bad], [])[0]!.quality.issues[0]!.code).toBe('FILL_PNL_MISSING');
  });
});

describe('CFD P&L helpers', () => {
  const gold = { contractSize: d(100), quoteCurrency: 'USD' };
  it('XAUUSD: 0.10 lot, +10 USD move = +100 USD; SELL is mirrored', () => {
    expectDec(cfdPnl('BUY', d('0.1'), d(2000), d(2010), gold), 100);
    expectDec(cfdPnl('SELL', d('0.1'), d(2000), d(2010), gold), -100);
    expectDec(riskToStop('BUY', d('0.1'), d(2000), d(1990), gold), 100);
    expect(riskToStop('BUY', d('0.1'), d(2000), d(2010), gold)).toBeNull(); // stop on the wrong side
  });
  it('detects a reported P&L inconsistent with prices (wrong contract size)', () => {
    expect(checkReportedPnl(d(100), d(100))).toBeNull();
    expect(checkReportedPnl(d(10), d(100))!.issues[0]!.code).toBe('PNL_MISMATCH');
    // EUR account: 100 USD at 1 USD = 0.92 EUR
    expect(checkReportedPnl(d(92), d(100), d('0.92'))).toBeNull();
  });
});

describe('statistics', () => {
  const positions = [
    trade('t1', 'BUY', '2026-11-02T08:00:00Z', '2026-11-02T08:30:00Z', 120),
    trade('t2', 'SELL', '2026-11-02T09:00:00Z', '2026-11-02T10:00:00Z', -80),
    trade('t3', 'BUY', '2026-11-02T10:05:00Z', '2026-11-02T12:05:00Z', -60),
    trade('t4', 'BUY', '2026-11-03T08:00:00Z', '2026-11-03T08:20:00Z', 200),
    trade('t5', 'SELL', '2026-11-03T09:00:00Z', '2026-11-03T09:10:00Z', 0),
    trade('t6', 'SELL', '2026-11-10T09:00:00Z', '2026-11-10T09:45:00Z', -100),
  ];
  const s = computeStats(buildUnits(positions, []), { timeZone: TZ });

  it('core figures', () => {
    expect([s.count, s.wins, s.losses, s.breakevens]).toEqual([6, 2, 3, 1]);
    expectDec(s.netPnl, 80);
    expectDec(s.grossProfit, 320);
    expectDec(s.grossLoss, -240);
    expectClose(s.profitFactor, dec(320).div(240), '1e-30');
    expectDec(s.avgWin, 160);
    expectDec(s.avgLoss, -80);
    expectDec(s.payoffRatio, 2);
    expectClose(s.winRate, dec(2).div(6), '1e-30');
    expectDec(s.winRateExBreakeven, '0.4');
    expectClose(s.expectancy, dec(80).div(6), '1e-30');
    expectDec(s.largestWin, 200);
    expectDec(s.largestLoss, -100);
  });

  it('streaks ignore break-evens; holding time of losers vs winners', () => {
    expect(s.maxConsecutiveLosses).toBe(2);
    expect(s.maxConsecutiveWins).toBe(1);
    expect(s.currentStreak).toEqual({ outcome: 'LOSS', length: 1 });
    expect(s.avgHoldingMinutesWin).toBe(25);
    expect(s.avgHoldingMinutesLoss).toBe((60 + 120 + 45) / 3);
  });

  it('activity rates over active days and weeks', () => {
    expect(s.activeDays).toBe(3);
    expectDec(s.tradesPerActiveDay, 2);
    expect(s.activeWeeks).toBe(2);
    expectDec(s.tradesPerActiveWeek, 3);
  });

  it('breakdowns: long vs short, by instrument', () => {
    const units = buildUnits(positions, []);
    const dir = groupStats(units, DIMENSIONS.direction, { timeZone: TZ });
    expect(dir.map((g) => [g.key, g.stats.netPnl.toFixed()])).toEqual([
      ['Long (BUY)', '260'],
      ['Short (SELL)', '-180'],
    ]);
  });

  it('no losses → profit factor is null (not infinity)', () => {
    const only = computeStats(buildUnits([trade('w', 'BUY', '2026-11-02T08:00:00Z', '2026-11-02T08:30:00Z', 10)], []), { timeZone: TZ });
    expect(only.profitFactor).toBeNull();
  });
});

describe('behavioural analytics', () => {
  const ideas: IdeaInput[] = [
    { id: 'a', bias: 'LONG', plannedRisk: d(50) },
    { id: 'b', bias: 'LONG', plannedRisk: d(50) },
    { id: 'c', bias: 'LONG', plannedRisk: d(50) },
  ];
  const positions = [
    // Day 1: loss, then revenge trade 5 min later with 3× size, against bias, loses again → 3rd and 4th trades (overtrading at threshold 2)
    trade('d1-1', 'BUY', '2026-11-02T08:00:00Z', '2026-11-02T08:30:00Z', -50, { ideaId: 'a', stopLoss: d(1995), takeProfit: d(2010) }),
    trade('d1-2', 'SELL', '2026-11-02T08:35:00Z', '2026-11-02T09:00:00Z', -90, { ideaId: 'b' }, 0.3),
    trade('d1-3', 'BUY', '2026-11-02T13:00:00Z', '2026-11-02T13:30:00Z', 40),
    trade('d1-4', 'BUY', '2026-11-02T14:00:00Z', '2026-11-02T14:30:00Z', -30),
    // Day 2 (after a losing day): early exit winner
    pos('d2-1', 'BUY', [open('2026-11-03T08:00:00Z', '0.1', 2000), close('2026-11-03T08:20:00Z', '0.1', 2003, 30)], { ideaId: 'c', stopLoss: d(1995), takeProfit: d(2010) }),
  ];
  const units = buildUnits(positions, ideas);
  const r = analyzeBehavior(units, { timeZone: TZ, overtradingThreshold: 2 });

  it('performance after a loss vs first trade of the day', () => {
    expect(r.sequence.firstOfDay.count).toBe(2);
    expect(r.sequence.afterLoss.count).toBe(2); // d1-2 after d1-1, d1-3 after d1-2
    expect(r.sequence.afterWin.count).toBe(1); // d1-4 after d1-3
    expectDec(r.sequence.afterLoss.netPnl, -50);
  });

  it('loss streak buckets', () => {
    const two = r.afterLossStreak.find((b) => b.streak === '2')!;
    expect(two.stats.count).toBe(1); // d1-3 taken after 2 consecutive losses
  });

  it('detects revenge trading with size escalation', () => {
    expect(r.revenge.flagged.map((f) => f.unit.positionIds[0])).toEqual(['d1-2']);
    expect(r.revenge.sizeEscalations).toBe(1);
    expect(r.revenge.flagged[0]!.reason).toMatch(/5 min after a loss, with 3.0× the size/);
  });

  it('quantifies overtrading: trades beyond the daily threshold', () => {
    expect(r.overtrading.tradesBeyondThreshold).toBe(2);
    expectDec(r.overtrading.netBeyondThreshold, 10); // +40 − 30
    expect(r.overtrading.days).toEqual([{ date: '2026-11-02', trades: 4, net: d(-130) }]);
  });

  it('trading against the initial bias', () => {
    expect(r.bias.againstBias.count).toBe(1);
    expectDec(r.bias.againstBias.netPnl, -90);
    expect(r.bias.withBias.count).toBe(2);
  });

  it('direction flips within a day', () => {
    expect(r.directionFlips.days).toEqual([{ date: '2026-11-02', instrument: 'XAUUSD', flips: 2 }]);
  });

  it('early exit vs planned target, and losers held to the full stop', () => {
    expect(r.exits.winnersWithTarget).toBe(1);
    expect(r.exits.earlyExits).toHaveLength(1);
    expectDec(r.exits.avgTargetCaptured, '0.3');
    expectDec(r.exits.rLeftOnTable, '1.4'); // (10 − 3) / 5
    expect(r.exits.fullStopLosers.map((f) => f.unit.positionIds[0])).toEqual(['d1-1']); // −5 on a 5-point stop
  });

  it('actual vs planned risk', () => {
    expect(r.risk.losersWithPlannedRisk).toBe(2);
    expect(r.risk.exceeded.map((f) => f.unit.positionIds[0])).toEqual(['d1-2']); // lost 90 on 50 planned
  });

  it('the day after a losing day', () => {
    expect(r.dayAfter.losingDay.count).toBe(1);
    expectDec(r.dayAfter.avgTradesAfterLosingDay, 1);
  });

  it('trades-per-day buckets and index in day', () => {
    expect(r.byTradesPerDay.find((b) => b.bucket === '4-5')!.days).toBe(1);
    expect(r.byIndexInDay.find((b) => b.index === '2')!.stats.count).toBe(1);
  });
});

describe('trading calendar', () => {
  it('books partial closes on their own day (Paris time) and keeps deposits separate', () => {
    // Closed in two parts: 23:30 UTC on Nov 2 = 00:30 Nov 3 in Paris.
    const p = pos('c1', 'BUY', [open('2026-11-02T09:00:00Z', 1, 2000), close('2026-11-02T15:00:00Z', '0.5', 2002, 100, '-1'), close('2026-11-02T23:30:00Z', '0.5', 1999, -50)]);
    const txs: LedgerTransaction[] = [
      f.externalTransfer({ id: 'dep', occurredAt: at('2026-11-02T08:00:00Z'), accountId: ACC, categoryId: CAT.external, currency: 'USD', amount: d(1000), direction: 'IN' }),
      f.tradeResult({ id: 'r1', occurredAt: at('2026-11-02T15:00:00Z'), accountId: ACC, currency: 'USD', grossPnl: d(100), commission: d(-1), pnlCategoryId: CAT.tradingPnl, commissionCategoryId: CAT.commission, swapCategoryId: CAT.swap })!,
      f.tradeResult({ id: 'r2', occurredAt: at('2026-11-02T23:30:00Z'), accountId: ACC, currency: 'USD', grossPnl: d(-50), pnlCategoryId: CAT.tradingPnl, commissionCategoryId: CAT.commission, swapCategoryId: CAT.swap })!,
    ];
    const units = buildUnits([p], []);
    const cal = tradingCalendar({
      units,
      positions: [p],
      effects: scopeEffects(txs, new Set([ACC]), { baseCurrency: 'EUR' }),
      timeZone: TZ,
      from: '2026-11-02',
      to: '2026-11-03',
      currency: 'USD',
      notes: [{ date: '2026-11-03', text: 'Held overnight — not in plan' }],
    });
    const [nov2, nov3] = cal.days;
    expectDec(nov2!.netPnl, 99);
    expectDec(nov2!.commission, -1);
    expectDec(nov2!.deposits, 1000);
    expect(nov2!.tradesClosed).toBe(0);
    expectDec(nov3!.netPnl, -50);
    expect(nov3!.tradesClosed).toBe(1);
    expect(nov3!.losses).toBe(0); // the idea as a whole made +50 → a win
    expect(nov3!.wins).toBe(1);
    expect(nov3!.notes).toEqual(['Held overnight — not in plan']);
    expect(cal.totals).toMatchObject({ greenDays: 1, redDays: 1, tradesClosed: 1 });
  });
});

describe('capital evolution (cash-flow adjusted)', () => {
  const tp = (id: string, iso: string, gross: number, commission = 0) =>
    f.tradeResult({ id, occurredAt: at(iso), accountId: ACC, currency: 'EUR', grossPnl: d(gross), commission: d(commission), pnlCategoryId: CAT.tradingPnl, commissionCategoryId: CAT.commission, swapCategoryId: CAT.swap })!;

  const txs: LedgerTransaction[] = [
    f.transfer({ id: 'e1', occurredAt: at('2026-01-05'), fromAccountId: 'acc-bank', toAccountId: ACC, currency: 'EUR', amount: d(500), type: 'DEPOSIT' }),
    tp('e2', '2026-01-10', -118, -2),
    f.transfer({ id: 'e3', occurredAt: at('2026-02-01'), fromAccountId: 'acc-bank', toAccountId: ACC, currency: 'EUR', amount: d(300), type: 'DEPOSIT' }),
    f.bonusCredit({ id: 'e3b', occurredAt: at('2026-02-01T01:00:00Z'), accountId: ACC, bonusCategoryId: CAT.bonus, currency: 'EUR', amount: d(150) }),
    tp('e4', '2026-02-15', 273, -3),
    f.transfer({ id: 'e5', occurredAt: at('2026-03-01'), fromAccountId: ACC, toAccountId: 'acc-bank', currency: 'EUR', amount: d(100), type: 'WITHDRAWAL' }),
    f.bonusRemoval({ id: 'e6', occurredAt: at('2026-03-01T01:00:00Z'), accountId: ACC, bonusCategoryId: CAT.bonus, currency: 'EUR', amount: d(150) }),
  ];
  const summary = tradingCapital({
    accountIds: [ACC],
    transactions: txs,
    snapshots: [],
    currency: 'EUR',
    baseCurrency: 'EUR',
    fx: new FxTable(),
    timeZone: TZ,
    asOf: at('2026-03-31'),
    openPositionsAt: () => false,
  });

  it("reproduces the user's example: 800 in, 100 out, +150 trading, equity 850", () => {
    expectDec(summary.deposits, 800);
    expectDec(summary.withdrawals, 100);
    expectDec(summary.netExternalCapital, 700);
    expectDec(summary.realized.grossPnl, 155);
    expectDec(summary.realized.commissions, -5);
    expectDec(summary.realized.net, 150);
    expectDec(summary.balance, 850);
    expectDec(summary.personalEquity.value, 850);
    expectDec(summary.netTradingPerformance.value, 150);
    expectDec(summary.reconciliationDifference, 0);
    expect(summary.personalEquity.quality.status).toBe('OK');
  });

  it('the bonus never counts as own money or performance', () => {
    expectDec(summary.bonus.received, 150);
    expectDec(summary.bonus.removed, 150);
    expectDec(summary.bonus.current, 0);
    const midBonus = summary.series.find((p) => p.transactionId === 'e4')!;
    expectDec(midBonus.credit, 150);
    expectDec(midBonus.balance, 950);
  });

  it('returns: 21.43 % on net invested capital, TWR 6.18 %', () => {
    expectClose(summary.performance.returnOnNetInvested.value, '0.2142857142857', '1e-12');
    expect(summary.performance.twr.value!.toFixed(4)).toBe('0.0618');
  });

  it('since the balance peak: what came from trading vs withdrawals', () => {
    expectDec(summary.sincePeak.peakBalance, 950);
    expectDec(summary.sincePeak.withdrawals, 100);
    expectDec(summary.sincePeak.tradingResult, 0);
  });

  it('P&L drawdown is measured on the trading result, not on the balance', () => {
    // cumulative realised: 0 → −120 → +150 (withdrawal does not create a drawdown)
    expectDec(summary.pnlDrawdown.max!.depth, 120);
    expect(summary.pnlDrawdown.current).toBeNull();
  });

  it('missing floating P&L with open positions is flagged, not invented', () => {
    const s = tradingCapital({
      accountIds: [ACC],
      transactions: txs,
      snapshots: [],
      currency: 'EUR',
      baseCurrency: 'EUR',
      fx: new FxTable(),
      timeZone: TZ,
      asOf: at('2026-03-31'),
      openPositionsAt: () => true,
    });
    expect(s.unrealized.value).toBeNull();
    expect(s.netTradingPerformance.value).toBeNull();
    expect(s.personalEquity.quality.issues.map((i) => i.code)).toContain('EXCLUDES_OPEN_PNL');
  });

  it('uses a broker snapshot for floating P&L', () => {
    const s = tradingCapital({
      accountIds: [ACC],
      transactions: txs,
      snapshots: [{ accountId: ACC, at: at('2026-03-30'), currency: 'EUR', balance: d(850), equity: d(812), credit: ZERO }],
      currency: 'EUR',
      baseCurrency: 'EUR',
      fx: new FxTable(),
      timeZone: TZ,
      asOf: at('2026-03-31'),
      openPositionsAt: () => true,
    });
    expectDec(s.unrealized.value, -38);
    expectDec(s.personalEquity.value, 812);
    expectDec(s.netTradingPerformance.value, 112);
    expectDec(s.reconciliationDifference, 0);
  });
});
