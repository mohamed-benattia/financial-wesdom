import { type Dec, ZERO, dec } from '../core/decimal';
import { localDateOf } from '../core/dates';
import { type QualityIssue, type QualityStatus, type Valued, valued } from '../core/quality';
import type { FxTable } from '../fx/fx-table';
import { type LedgerLine, type LedgerTransaction, sortTransactions } from '../ledger/types';

/**
 * Cost-basis methods:
 *  AVERAGE_COST – French "PMP" (prix moyen pondéré): one pooled cost per position.
 *  FIFO         – first in, first out.
 */
export type CostMethod = 'AVERAGE_COST' | 'FIFO';

export interface Lot {
  acquiredAt: Date;
  quantity: Dec;
  /** Remaining cost of this lot in the position's cost currency. */
  cost: Dec;
  /** Remaining cost in the base currency, null if unknown (missing FX). */
  costBase: Dec | null;
  sourceTransactionId: string;
}

export interface Disposal {
  transactionId: string;
  at: Date;
  accountId: string;
  assetId: string;
  quantity: Dec;
  /** Net consideration received (after fees), cost currency. */
  proceeds: Dec;
  costRemoved: Dec;
  /** proceeds − costRemoved, cost currency. */
  realized: Dec;
  proceedsBase: Dec | null;
  costRemovedBase: Dec | null;
  realizedBase: Dec | null;
  /** Units sold that were never recorded as acquired (oversell). Realised P&L is then unreliable. */
  unmatchedQuantity: Dec;
}

export interface Position {
  accountId: string;
  assetId: string;
  method: CostMethod;
  /** Currency of `cost` (first acquisition currency). */
  currency: string | null;
  quantity: Dec;
  cost: Dec;
  costBase: Dec | null;
  /** cost / quantity in the cost currency (the "PRU"); null when flat. */
  averageCost: Dec | null;
  lots: Lot[];
  realized: Dec;
  realizedBase: Dec | null;
  disposals: Disposal[];
  /** Fees embedded in acquisitions/disposals (informational). */
  feesPaid: Dec;
  issues: QualityIssue[];
  status: QualityStatus;
}

export interface ReplayOptions {
  methodFor?: (accountId: string) => CostMethod;
  baseCurrency: string;
  /** Used to value non-base considerations at the transaction date when amountBase is absent. */
  fx?: FxTable;
  timeZone: string;
  asOf?: Date;
}

export const positionKey = (accountId: string, assetId: string): string => `${accountId}|${assetId}`;

/**
 * Replays every ASSET line chronologically and derives positions, lots, cost basis and
 * realised P&L. Facts in, figures out: editing any past transaction and replaying gives
 * consistent results (nothing derived is stored).
 *
 * Rules:
 *  - acquisition (quantity > 0): cost = costBasis ?? consideration (fees already included);
 *  - disposal (quantity < 0): proceeds = −consideration (net of fees); realised = proceeds − cost removed;
 *  - ASSET_TRANSFER between own accounts: lots move with their original cost and dates (not a sale);
 *    fewer units received than sent (network fee) keeps the full cost on the units received;
 *  - SPLIT: units scale, cost unchanged;
 *  - selling everything removes exactly the remaining cost (no rounding residue);
 *  - overselling is flagged (missing purchase history), never silently accepted.
 */
export function replayPositions(transactions: Iterable<LedgerTransaction>, options: ReplayOptions): Map<string, Position> {
  const positions = new Map<string, Position>();
  const methodFor = options.methodFor ?? (() => 'AVERAGE_COST' as const);
  const asOf = options.asOf?.getTime();

  const get = (accountId: string, assetId: string): Position => {
    const key = positionKey(accountId, assetId);
    let p = positions.get(key);
    if (!p) {
      p = {
        accountId,
        assetId,
        method: methodFor(accountId),
        currency: null,
        quantity: ZERO,
        cost: ZERO,
        costBase: ZERO,
        averageCost: null,
        lots: [],
        realized: ZERO,
        realizedBase: ZERO,
        disposals: [],
        feesPaid: ZERO,
        issues: [],
        status: 'OK',
      };
      positions.set(key, p);
    }
    return p;
  };

  const toBase = (amount: Dec, line: LedgerLine, at: Date): Valued<Dec> => {
    if (line.amountBase !== null && line.amountBase !== undefined && amount.equals(line.amount.abs())) {
      return valued(line.amountBase.abs());
    }
    if (line.currency === options.baseCurrency) return valued(amount);
    if (!options.fx) {
      return { value: null, quality: { status: 'MISSING', issues: [{ code: 'FX_MISSING', status: 'MISSING', message: `No FX table to convert ${line.currency}` }] } };
    }
    return options.fx.convert(amount, line.currency, options.baseCurrency, localDateOf(at, options.timeZone));
  };

  for (const tx of sortTransactions(transactions)) {
    if (asOf !== undefined && tx.occurredAt.getTime() > asOf) break;
    const assetLines = tx.lines.filter((l) => l.kind === 'ASSET' && l.accountId && l.assetId && l.quantity);
    if (assetLines.length === 0) continue;

    if (tx.type === 'SPLIT') {
      for (const line of assetLines) applySplit(get(line.accountId!, line.assetId!), line.quantity!, tx);
      continue;
    }

    if (tx.type === 'ASSET_TRANSFER') {
      const outs = assetLines.filter((l) => l.quantity!.lessThan(0));
      const ins = assetLines.filter((l) => l.quantity!.greaterThan(0));
      for (const out of outs) {
        const inLine = ins.find((l) => l.assetId === out.assetId);
        const source = get(out.accountId!, out.assetId!);
        const removed = removeQuantity(source, out.quantity!.negated(), tx, 'TRANSFER');
        if (!inLine) {
          addIssue(source, 'TRANSFER_WITHOUT_DESTINATION', 'ESTIMATED', `Transfer ${tx.id} has no receiving line for ${out.assetId}`);
          continue;
        }
        const dest = get(inLine.accountId!, inLine.assetId!);
        receiveLots(dest, removed, out.quantity!.negated(), inLine.quantity!, source.currency ?? out.currency, tx);
      }
      continue;
    }

    for (const line of assetLines) {
      const position = get(line.accountId!, line.assetId!);
      if (line.feeAmount) position.feesPaid = position.feesPaid.plus(line.feeAmount);
      if (position.currency === null) position.currency = line.currency;
      else if (position.currency !== line.currency) {
        addIssue(position, 'MIXED_COST_CURRENCY', 'ESTIMATED', `Position mixes ${position.currency} and ${line.currency}; cost in ${position.currency} is unreliable, use base-currency figures.`);
      }

      if (line.quantity!.greaterThan(0)) {
        const cost = line.costBasis ?? line.amount;
        let costBase: Dec | null;
        if (line.costBasis) {
          const conv = line.currency === options.baseCurrency ? valued(cost) : toBase(cost, { ...line, amountBase: null }, tx.occurredAt);
          costBase = conv.value;
          if (conv.value === null) {
            addIssue(position, 'COST_BASE_FX_MISSING', 'MISSING', `Missing FX to express the historical cost of ${tx.id} in ${options.baseCurrency}`);
          } else if (line.currency !== options.baseCurrency) {
            addIssue(position, 'HISTORICAL_COST_FX_ESTIMATED', 'ESTIMATED', 'Historical cost basis converted to the base currency at the opening-date rate.');
          }
        } else {
          const conv = toBase(cost, line, tx.occurredAt);
          costBase = conv.value;
          if (conv.value === null) addIssue(position, 'COST_BASE_FX_MISSING', 'MISSING', `Missing FX to value acquisition ${tx.id} in ${options.baseCurrency}`);
        }
        addLot(position, { acquiredAt: tx.occurredAt, quantity: line.quantity!, cost, costBase, sourceTransactionId: tx.id });
      } else {
        const quantity = line.quantity!.negated();
        const proceeds = line.amount.negated();
        const proceedsBaseV = toBase(proceeds.abs(), line, tx.occurredAt);
        const proceedsBase = proceedsBaseV.value === null ? null : proceeds.lessThan(0) ? proceedsBaseV.value.negated() : proceedsBaseV.value;
        const removed = removeQuantity(position, quantity, tx, 'DISPOSAL');
        const costRemoved = removed.reduce((acc, l) => acc.plus(l.cost), ZERO);
        const costRemovedBase = removed.every((l) => l.costBase !== null)
          ? removed.reduce((acc, l) => acc.plus(l.costBase!), ZERO)
          : null;
        const matched = removed.reduce((acc, l) => acc.plus(l.quantity), ZERO);
        const rawUnmatched = quantity.minus(matched);
        const unmatched = rawUnmatched.abs().lessThanOrEqualTo(QUANTITY_DUST) ? ZERO : rawUnmatched;
        const realized = proceeds.minus(costRemoved);
        const realizedBase = proceedsBase !== null && costRemovedBase !== null ? proceedsBase.minus(costRemovedBase) : null;
        position.realized = position.realized.plus(realized);
        position.realizedBase = position.realizedBase !== null && realizedBase !== null ? position.realizedBase.plus(realizedBase) : null;
        position.disposals.push({
          transactionId: tx.id,
          at: tx.occurredAt,
          accountId: position.accountId,
          assetId: position.assetId,
          quantity,
          proceeds,
          costRemoved,
          realized,
          proceedsBase,
          costRemovedBase,
          realizedBase,
          unmatchedQuantity: unmatched,
        });
        if (realizedBase === null) {
          addIssue(position, 'REALIZED_BASE_MISSING', 'MISSING', `Realised P&L of ${tx.id} cannot be expressed in ${options.baseCurrency} (missing FX or cost).`);
        }
      }
    }
  }

  for (const p of positions.values()) refresh(p);
  return positions;
}

function addIssue(p: Position, code: string, status: QualityStatus, message: string): void {
  if (!p.issues.some((i) => i.code === code && i.message === message)) p.issues.push({ code, status, message });
  const rank: Record<QualityStatus, number> = { OK: 0, ESTIMATED: 1, STALE: 2, MISSING: 3 };
  if (rank[status] > rank[p.status]) p.status = status;
}

/** Totals are always derived from the lots (single source of truth). */
function syncTotals(p: Position): void {
  let quantity = ZERO;
  let cost = ZERO;
  let costBase: Dec | null = ZERO;
  for (const l of p.lots) {
    quantity = quantity.plus(l.quantity);
    cost = cost.plus(l.cost);
    costBase = costBase === null || l.costBase === null ? null : costBase.plus(l.costBase);
  }
  p.quantity = quantity;
  p.cost = cost;
  p.costBase = costBase;
}

function addLot(p: Position, lot: Lot): void {
  if (p.method === 'AVERAGE_COST' && p.lots.length > 0) {
    const pool = p.lots[0]!;
    pool.quantity = pool.quantity.plus(lot.quantity);
    pool.cost = pool.cost.plus(lot.cost);
    pool.costBase = pool.costBase !== null && lot.costBase !== null ? pool.costBase.plus(lot.costBase) : null;
  } else if (p.method === 'FIFO') {
    // keep lots ordered by acquisition date (transfers can bring older lots)
    const idx = p.lots.findIndex((l) => l.acquiredAt.getTime() > lot.acquiredAt.getTime());
    if (idx === -1) p.lots.push({ ...lot });
    else p.lots.splice(idx, 0, { ...lot });
  } else {
    p.lots.push({ ...lot });
  }
  syncTotals(p);
}

/**
 * Quantities closer than this are the same quantity. Far below any real asset precision
 * (ETH has 18 decimals) and far above 40-digit arithmetic noise, so a split by 7 followed
 * by "sell everything" never leaves dust or a phantom oversell.
 */
export const QUANTITY_DUST = dec('1e-24');

/** Removes `quantity` units and returns the removed lot fragments (cost included). */
function removeQuantity(p: Position, quantity: Dec, tx: LedgerTransaction, reason: 'DISPOSAL' | 'TRANSFER'): Lot[] {
  const removed: Lot[] = [];
  let remaining = quantity;
  while (remaining.greaterThan(QUANTITY_DUST) && p.lots.length > 0) {
    const lot = p.lots[0]!;
    if (lot.quantity.lessThanOrEqualTo(remaining.plus(QUANTITY_DUST))) {
      removed.push({ ...lot });
      remaining = remaining.minus(lot.quantity);
      if (remaining.lessThan(0)) remaining = ZERO; // dust difference absorbed
      p.lots.shift();
    } else {
      const cost = lot.cost.times(remaining).div(lot.quantity);
      const costBase = lot.costBase === null ? null : lot.costBase.times(remaining).div(lot.quantity);
      removed.push({ acquiredAt: lot.acquiredAt, quantity: remaining, cost, costBase, sourceTransactionId: lot.sourceTransactionId });
      lot.quantity = lot.quantity.minus(remaining);
      lot.cost = lot.cost.minus(cost);
      lot.costBase = lot.costBase === null || costBase === null ? null : lot.costBase.minus(costBase);
      remaining = ZERO;
    }
  }
  if (remaining.greaterThan(QUANTITY_DUST)) {
    addIssue(
      p,
      reason === 'DISPOSAL' ? 'OVERSELL' : 'TRANSFER_EXCEEDS_HOLDINGS',
      'MISSING',
      `${tx.id}: ${remaining.toFixed()} units of ${p.assetId} ${reason === 'DISPOSAL' ? 'sold' : 'transferred'} were never recorded as acquired in ${p.accountId} (missing purchase history).`,
    );
  }
  syncTotals(p);
  return removed;
}

/**
 * Rescale lot quantities so they sum EXACTLY to `newTotal` (no repeating-decimal residue):
 * each lot gets q × newTotal / oldTotal, the last one takes the remainder.
 */
function rescale(lots: Lot[], oldTotal: Dec, newTotal: Dec): Lot[] {
  if (lots.length === 0 || oldTotal.isZero()) return lots;
  let assigned = ZERO;
  return lots.map((lot, i) => {
    const quantity = i === lots.length - 1 ? newTotal.minus(assigned) : lot.quantity.times(newTotal).div(oldTotal);
    assigned = assigned.plus(quantity);
    return { ...lot, quantity };
  });
}

function receiveLots(dest: Position, lots: Lot[], sent: Dec, received: Dec, sourceCurrency: string, tx: LedgerTransaction): void {
  if (dest.currency === null) dest.currency = sourceCurrency;
  else if (dest.currency !== sourceCurrency) {
    addIssue(dest, 'MIXED_COST_CURRENCY', 'ESTIMATED', `Received lots cost in ${sourceCurrency} but the position is kept in ${dest.currency}; use base-currency figures.`);
  }
  const movedQty = lots.reduce((acc, l) => acc.plus(l.quantity), ZERO);
  // Units received that correspond to the units actually moved (all of them unless the source oversold).
  const matchedReceived = sent.isZero() ? ZERO : movedQty.times(received).div(sent);
  for (const lot of rescale(lots, movedQty, matchedReceived)) addLot(dest, lot);
  const unmatched = received.minus(matchedReceived);
  if (unmatched.greaterThan(0)) {
    addLot(dest, { acquiredAt: tx.occurredAt, quantity: unmatched, cost: ZERO, costBase: null, sourceTransactionId: tx.id });
    addIssue(dest, 'COST_UNKNOWN', 'MISSING', `${tx.id}: ${unmatched.toFixed()} units received without known cost.`);
  }
}

function applySplit(p: Position, delta: Dec, tx: LedgerTransaction): void {
  if (!p.quantity.greaterThan(0)) {
    addIssue(p, 'SPLIT_WITHOUT_POSITION', 'ESTIMATED', `${tx.id}: split on an empty position`);
    return;
  }
  const newTotal = p.quantity.plus(delta);
  if (!newTotal.greaterThan(0)) {
    addIssue(p, 'INVALID_SPLIT', 'MISSING', `${tx.id}: split would remove all units`);
    return;
  }
  p.lots = rescale(p.lots, p.quantity, newTotal);
  syncTotals(p);
}

function refresh(p: Position): void {
  p.averageCost = p.quantity.greaterThan(0) ? p.cost.div(p.quantity) : null;
}

/** All disposals across positions, chronological. */
export function allDisposals(positions: Map<string, Position>): Disposal[] {
  return [...positions.values()].flatMap((p) => p.disposals).sort((a, b) => a.at.getTime() - b.at.getTime());
}
