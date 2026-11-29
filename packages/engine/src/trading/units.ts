import { type Dec, ONE, ZERO, dec } from '../core/decimal';
import { localDateOf } from '../core/dates';
import { type Quality, OK, mergeQuality, qualityIssue } from '../core/quality';
import type { FxTable } from '../fx/fx-table';
import type { CloseReason, Direction, IdeaInput, Outcome, PositionInput, TradeUnit } from './types';

export interface UnitOptions {
  /** IDEA: positions grouped by trade idea (default). EXECUTION: each position alone. */
  mode?: 'IDEA' | 'EXECUTION';
  /** |net P&L| at or below this amount counts as break-even. Default 0 (exact). */
  breakEvenAmount?: Dec;
  /** |R multiple| at or below this counts as break-even when planned risk is known. Default none. */
  breakEvenR?: Dec | null;
}

/**
 * Build analysis units. In IDEA mode, all positions of a trade idea form ONE decision:
 * a scaled-in idea closed in three parts is one win or one loss, judged on its total
 * net result. Positions without an idea are their own unit.
 */
export function buildUnits(positions: PositionInput[], ideas: IdeaInput[], options: UnitOptions = {}): TradeUnit[] {
  const mode = options.mode ?? 'IDEA';
  const ideaById = new Map(ideas.map((i) => [i.id, i]));
  const groups = new Map<string, PositionInput[]>();
  for (const p of positions) {
    const key = mode === 'IDEA' && p.ideaId ? `idea:${p.ideaId}` : `pos:${p.id}`;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }
  const units: TradeUnit[] = [];
  for (const [key, group] of groups) {
    const ideaId = group[0]!.ideaId;
    units.push(buildUnit(key, group, ideaId ? (ideaById.get(ideaId) ?? null) : null, options));
  }
  return units.sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime() || (a.key < b.key ? -1 : 1));
}

function buildUnit(key: string, positions: PositionInput[], idea: IdeaInput | null, options: UnitOptions): TradeUnit {
  let quality: Quality = OK;
  let gross = ZERO;
  let commission = ZERO;
  let swap = ZERO;
  let volOpen = ZERO;
  let volClose = ZERO;
  let entryNotional = ZERO;
  let exitNotional = ZERO;
  let openedAt: Date | null = null;
  let lastClose: Date | null = null;
  let closeFills = 0;
  let allClosed = true;
  const closeReasons: CloseReason[] = [];
  const directions = new Set<Direction>();
  const instruments = new Set<string>();
  const currencies = new Set<string>();
  const accountIds = new Set<string>();
  const tags = new Set<string>(idea?.tags ?? []);

  for (const p of positions) {
    directions.add(p.direction);
    instruments.add(p.instrument);
    currencies.add(p.currency);
    accountIds.add(p.accountId);
    for (const t of p.tags ?? []) tags.add(t);
    if (p.closeReason) closeReasons.push(p.closeReason);
    let pOpen = ZERO;
    let pClose = ZERO;
    for (const f of p.fills) {
      commission = commission.plus(f.commission ?? ZERO);
      swap = swap.plus(f.swap ?? ZERO);
      if (f.side === 'OPEN') {
        pOpen = pOpen.plus(f.volume);
        entryNotional = entryNotional.plus(f.volume.times(f.price));
        if (!openedAt || f.at < openedAt) openedAt = f.at;
      } else {
        pClose = pClose.plus(f.volume);
        exitNotional = exitNotional.plus(f.volume.times(f.price));
        closeFills++;
        if (!lastClose || f.at > lastClose) lastClose = f.at;
        if (f.pnl === null || f.pnl === undefined) {
          quality = mergeQuality(quality, qualityIssue('FILL_PNL_MISSING', 'MISSING', `Closing fill ${f.id} of position ${p.id} has no reported P&L.`));
        } else {
          gross = gross.plus(f.pnl);
        }
      }
    }
    if (pClose.greaterThan(pOpen)) {
      quality = mergeQuality(quality, qualityIssue('OVERCLOSED_POSITION', 'ESTIMATED', `Position ${p.id} closes more volume than it opened.`));
    }
    if (pClose.lessThan(pOpen)) allClosed = false;
    volOpen = volOpen.plus(pOpen);
    volClose = volClose.plus(pClose);
    if (p.fills.length === 0) {
      quality = mergeQuality(quality, qualityIssue('POSITION_WITHOUT_FILLS', 'MISSING', `Position ${p.id} has no executions.`));
    }
  }
  if (currencies.size > 1) {
    quality = mergeQuality(quality, qualityIssue('MIXED_CURRENCIES', 'ESTIMATED', `Trade ${key} mixes accounts in ${[...currencies].join(', ')}.`));
  }

  const net = gross.plus(commission).plus(swap);
  const status = allClosed && volOpen.greaterThan(0) ? 'CLOSED' : 'OPEN';
  const plannedRisk = idea?.plannedRisk && idea.plannedRisk.greaterThan(0) ? idea.plannedRisk : null;
  const rMultiple = plannedRisk ? net.div(plannedRisk) : null;
  const firstPos = positions[0]!;

  let outcome: Outcome = 'OPEN';
  if (status === 'CLOSED') {
    const beAmount = options.breakEvenAmount ?? ZERO;
    const beR = options.breakEvenR ?? null;
    if (net.abs().lessThanOrEqualTo(beAmount) || (beR !== null && rMultiple !== null && rMultiple.abs().lessThanOrEqualTo(beR))) {
      outcome = 'BREAKEVEN';
    } else {
      outcome = net.greaterThan(0) ? 'WIN' : 'LOSS';
    }
  }

  const start = openedAt ?? firstPos.fills[0]?.at ?? new Date(0);
  const closedAt = status === 'CLOSED' ? lastClose : null;
  return {
    key,
    ideaId: idea?.id ?? firstPos.ideaId ?? null,
    positionIds: positions.map((p) => p.id),
    accountIds: [...accountIds].sort(),
    instrument: idea?.instrument ?? (instruments.size === 1 ? [...instruments][0]! : 'MIXED'),
    direction: idea?.direction ?? (directions.size === 1 ? [...directions][0]! : 'MIXED'),
    currency: currencies.size === 1 ? [...currencies][0]! : 'MIXED',
    openedAt: start,
    closedAt,
    status,
    volumeOpened: volOpen,
    volumeClosed: volClose,
    avgEntry: volOpen.greaterThan(0) ? entryNotional.div(volOpen) : null,
    avgExit: volClose.greaterThan(0) ? exitNotional.div(volClose) : null,
    grossPnl: gross,
    commission,
    swap,
    netPnl: net,
    outcome,
    plannedEntry: idea?.plannedEntry ?? null,
    stopLoss: idea?.plannedStop ?? firstPos.stopLoss ?? null,
    takeProfit: idea?.plannedTarget ?? firstPos.takeProfit ?? null,
    plannedRisk,
    rMultiple,
    holdingMinutes: closedAt ? (closedAt.getTime() - start.getTime()) / 60_000 : null,
    closeFills,
    closeReasons,
    bias: idea?.bias ?? null,
    signalSource: idea?.signalSource ?? null,
    signalProvider: idea?.signalProvider ?? null,
    strategy: idea?.strategy ?? null,
    session: idea?.session ?? null,
    tags: [...tags].sort(),
    followedPlan: idea?.followedPlan ?? null,
    quality,
  };
}

/**
 * Express units in a reporting currency using the FX rate of the close (or open) date.
 * Units already in that currency are returned unchanged.
 */
export function convertUnits(units: TradeUnit[], fx: FxTable, currency: string, timeZone: string): TradeUnit[] {
  return units.map((u) => {
    if (u.currency === currency) return u;
    if (u.currency === 'MIXED') {
      return { ...u, quality: mergeQuality(u.quality, qualityIssue('MIXED_CURRENCY_UNIT', 'MISSING', `Trade ${u.key} mixes currencies and cannot be converted.`)) };
    }
    const date = localDateOf(u.closedAt ?? u.openedAt, timeZone);
    const rate = fx.getRate(u.currency, currency, date);
    if (rate.value === null) return { ...u, quality: mergeQuality(u.quality, rate.quality) };
    const r = rate.value.rate;
    const conv = (x: Dec): Dec => x.times(r);
    return {
      ...u,
      currency,
      grossPnl: conv(u.grossPnl),
      commission: conv(u.commission),
      swap: conv(u.swap),
      netPnl: conv(u.netPnl),
      plannedRisk: u.plannedRisk ? conv(u.plannedRisk) : null,
      quality: mergeQuality(u.quality, rate.quality),
    };
  });
}

/** Contract specification used to recompute CFD P&L and risk from prices. */
export interface ContractSpec {
  /** Units of the underlying per 1.0 lot (XAUUSD often 100, EURUSD 100,000, BTCUSD often 1). */
  contractSize: Dec;
  /** Currency in which price differences are expressed (XAUUSD → USD). */
  quoteCurrency: string;
}

/** P&L in the quote currency: (exit − entry) × direction × volume × contract size. */
export function cfdPnl(direction: Direction, volume: Dec, entry: Dec, exit: Dec, spec: ContractSpec): Dec {
  const sign = direction === 'BUY' ? ONE : ONE.negated();
  return exit.minus(entry).times(sign).times(volume).times(spec.contractSize);
}

/** Money at risk between entry and stop, in the quote currency (positive), or null without a stop. */
export function riskToStop(direction: Direction, volume: Dec, entry: Dec, stop: Dec | null, spec: ContractSpec): Dec | null {
  if (!stop) return null;
  const loss = cfdPnl(direction, volume, entry, stop, spec);
  return loss.lessThan(0) ? loss.negated() : null;
}

/**
 * Compare a broker-reported P&L with the price-implied P&L (converted to the account
 * currency by `rate`). Returns null when consistent within `tolerance` (relative).
 */
export function checkReportedPnl(reported: Dec, implied: Dec, rate: Dec = ONE, tolerance: Dec = dec('0.02')): Quality | null {
  const expected = implied.times(rate);
  const diff = reported.minus(expected).abs();
  const scale = expected.abs().greaterThan(1) ? expected.abs() : ONE;
  if (diff.div(scale).lessThanOrEqualTo(tolerance)) return null;
  return qualityIssue(
    'PNL_MISMATCH',
    'ESTIMATED',
    `Reported P&L ${reported.toFixed(2)} differs from price-implied ${expected.toFixed(2)}: check the contract size or the FX rate.`,
  );
}
