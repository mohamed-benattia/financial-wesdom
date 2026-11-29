import { type Dec, ZERO, dec } from '../core/decimal';
import { type LocalDate, addDays, isoWeekKey, localDateOf } from '../core/dates';
import type { ScopeEffect } from '../ledger/flows';
import type { PositionInput, TradeUnit } from './types';

export interface CalendarDay {
  date: LocalDate;
  /** Decision units completed that day. */
  tradesClosed: number;
  /** Closing executions that day (partial closes count individually). */
  closingFills: number;
  tradesOpened: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRate: Dec | null;
  /** Realised trading result booked that day (P&L + commissions + swaps + other performance). */
  netPnl: Dec;
  grossPnl: Dec;
  commission: Dec;
  swap: Dec;
  /** Capital movements — shown separately, never part of P&L. */
  deposits: Dec;
  withdrawals: Dec;
  thirdParty: Dec;
  notes: string[];
}

export interface CalendarInput {
  units: TradeUnit[];
  positions?: PositionInput[];
  /** Ledger effects for the trading scope. When given, daily P&L comes from the ledger (authoritative). */
  effects?: ScopeEffect[];
  timeZone: string;
  from: LocalDate;
  to: LocalDate;
  /** Only ledger components in this currency are counted. */
  currency: string;
  notes?: Array<{ date: LocalDate; text: string }>;
}

export interface CalendarResult {
  days: CalendarDay[];
  weeks: Array<{ week: string; netPnl: Dec; tradesClosed: number; deposits: Dec; withdrawals: Dec }>;
  totals: { netPnl: Dec; tradesClosed: number; greenDays: number; redDays: number; flatDays: number };
}

/**
 * Daily trading calendar in the user's time zone. P&L is recognised on the day each
 * closing fill is booked, so a position closed in parts over two days contributes to both.
 */
export function tradingCalendar(input: CalendarInput): CalendarResult {
  const tz = input.timeZone;
  const days = new Map<LocalDate, CalendarDay>();
  for (let d = input.from; d <= input.to; d = addDays(d, 1)) {
    days.set(d, {
      date: d,
      tradesClosed: 0,
      closingFills: 0,
      tradesOpened: 0,
      wins: 0,
      losses: 0,
      breakevens: 0,
      winRate: null,
      netPnl: ZERO,
      grossPnl: ZERO,
      commission: ZERO,
      swap: ZERO,
      deposits: ZERO,
      withdrawals: ZERO,
      thirdParty: ZERO,
      notes: [],
    });
  }
  const day = (at: Date) => days.get(localDateOf(at, tz));

  for (const u of input.units) {
    const opened = day(u.openedAt);
    if (opened) opened.tradesOpened++;
    if (u.status !== 'CLOSED') continue;
    const closed = day(u.closedAt!);
    if (!closed) continue;
    closed.tradesClosed++;
    if (u.outcome === 'WIN') closed.wins++;
    else if (u.outcome === 'LOSS') closed.losses++;
    else if (u.outcome === 'BREAKEVEN') closed.breakevens++;
  }

  for (const p of input.positions ?? []) {
    for (const f of p.fills) {
      const dd = day(f.at);
      if (!dd) continue;
      if (f.side === 'CLOSE') dd.closingFills++;
      if (!input.effects && p.currency === input.currency) {
        dd.grossPnl = dd.grossPnl.plus(f.side === 'CLOSE' ? (f.pnl ?? ZERO) : ZERO);
        dd.commission = dd.commission.plus(f.commission ?? ZERO);
        dd.swap = dd.swap.plus(f.swap ?? ZERO);
        dd.netPnl = dd.grossPnl.plus(dd.commission).plus(dd.swap);
      }
    }
  }

  for (const e of input.effects ?? []) {
    const dd = day(e.transaction.occurredAt);
    if (!dd) continue;
    for (const c of e.components) {
      if (c.currency !== input.currency) continue;
      if (c.flowClass === 'EXTERNAL') {
        if (c.amount.greaterThan(0)) dd.deposits = dd.deposits.plus(c.amount);
        else dd.withdrawals = dd.withdrawals.plus(c.amount.negated());
      } else if (c.flowClass === 'THIRD_PARTY') {
        dd.thirdParty = dd.thirdParty.plus(c.amount);
      } else {
        dd.netPnl = dd.netPnl.plus(c.amount);
        if (c.bucket === 'TRADING_PNL') dd.grossPnl = dd.grossPnl.plus(c.amount);
        else if (c.bucket === 'TRADING_COMMISSION') dd.commission = dd.commission.plus(c.amount);
        else if (c.bucket === 'TRADING_SWAP') dd.swap = dd.swap.plus(c.amount);
      }
    }
  }

  for (const n of input.notes ?? []) days.get(n.date)?.notes.push(n.text);

  const weeks = new Map<string, { week: string; netPnl: Dec; tradesClosed: number; deposits: Dec; withdrawals: Dec }>();
  let greenDays = 0;
  let redDays = 0;
  let flatDays = 0;
  let totalNet = ZERO;
  let totalTrades = 0;
  for (const dd of days.values()) {
    const decided = dd.wins + dd.losses + dd.breakevens;
    dd.winRate = decided ? dec(dd.wins).div(decided) : null;
    const wk = isoWeekKey(dd.date);
    const w = weeks.get(wk) ?? { week: wk, netPnl: ZERO, tradesClosed: 0, deposits: ZERO, withdrawals: ZERO };
    w.netPnl = w.netPnl.plus(dd.netPnl);
    w.tradesClosed += dd.tradesClosed;
    w.deposits = w.deposits.plus(dd.deposits);
    w.withdrawals = w.withdrawals.plus(dd.withdrawals);
    weeks.set(wk, w);
    totalNet = totalNet.plus(dd.netPnl);
    totalTrades += dd.tradesClosed;
    const active = dd.tradesClosed > 0 || dd.closingFills > 0 || !dd.netPnl.isZero();
    if (active) {
      if (dd.netPnl.greaterThan(0)) greenDays++;
      else if (dd.netPnl.lessThan(0)) redDays++;
      else flatDays++;
    }
  }

  return {
    days: [...days.values()],
    weeks: [...weeks.values()],
    totals: { netPnl: totalNet, tradesClosed: totalTrades, greenDays, redDays, flatDays },
  };
}
