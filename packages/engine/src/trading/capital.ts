import type { AccountSnapshot } from '../accounts/types';
import { asEstimated } from '../core/aggregate';
import { type Dec, ZERO } from '../core/decimal';
import { localDateOf } from '../core/dates';
import { type Quality, type Valued, OK, atLeast, mergeQuality, missing, qualityIssue, valued } from '../core/quality';
import type { FxTable } from '../fx/fx-table';
import { computeBalances } from '../ledger/balances';
import { scopeEffects } from '../ledger/flows';
import { type LedgerTransaction, sortTransactions } from '../ledger/types';
import { type PerformanceReport, analyzePerformance } from '../performance/analyze';
import { type DrawdownResult, drawdown } from '../performance/drawdown';

export interface CapitalInput {
  /** Trading accounts in scope (one account, or several sharing a currency). */
  accountIds: string[];
  transactions: LedgerTransaction[];
  snapshots: AccountSnapshot[];
  /** Reporting currency — normally the accounts' own currency. */
  currency: string;
  baseCurrency: string;
  fx: FxTable;
  timeZone: string;
  asOf: Date;
  /** From the trade sub-ledger: are CFD positions open at this instant? (null/absent = unknown) */
  openPositionsAt?: (at: Date) => boolean | null;
  /** Floating P&L from snapshots older than this is STALE. Default 31 days. */
  snapshotStaleAfterDays?: number;
}

export type CapitalEventKind = 'DEPOSIT' | 'WITHDRAWAL' | 'BONUS' | 'TRADING' | 'ADJUSTMENT' | 'OTHER';

export interface CapitalPoint {
  at: Date;
  transactionId: string;
  kind: CapitalEventKind;
  /** Own cash balance after the event. */
  balance: Dec;
  /** Broker credit (bonus) after the event. */
  credit: Dec;
  cumulativeDeposits: Dec;
  cumulativeWithdrawals: Dec;
  /** deposits − withdrawals (+ opening capital). */
  netExternalCapital: Dec;
  cumulativeThirdParty: Dec;
  /** Realised trading result so far (P&L + commissions + swaps + other performance). */
  cumulativeRealized: Dec;
}

export interface CapitalSummary {
  currency: string;
  /** Money you put in (transfers in, opening balance, external deposits). */
  deposits: Dec;
  /** Money you took out. */
  withdrawals: Dec;
  netExternalCapital: Dec;
  bonus: { received: Dec; removed: Dec; convertedToCash: Dec; current: Dec };
  /** Other third-party money (e.g. negative-balance protection) credited to your balance. */
  otherThirdParty: Dec;
  realized: { grossPnl: Dec; commissions: Dec; swaps: Dec; otherPerformance: Dec; unexplained: Dec; net: Dec };
  unrealized: Valued<Dec>;
  /** Own cash balance (ledger). */
  balance: Dec;
  /** Broker-style equity = balance + credit + unrealised. */
  equity: Valued<Dec>;
  /** Your money only = balance + unrealised (credit excluded). */
  personalEquity: Valued<Dec>;
  /** Realised net + unrealised: what trading actually earned or lost. */
  netTradingPerformance: Valued<Dec>;
  /** personalEquity − (net external capital + third-party + trading performance); non-zero only from FX translation. */
  reconciliationDifference: Dec | null;
  /** Peak of own equity (balance-based) and what happened since. */
  sincePeak: {
    peakAt: Date | null;
    peakBalance: Dec;
    tradingResult: Dec;
    deposits: Dec;
    withdrawals: Dec;
    thirdParty: Dec;
  };
  /** Drawdown of cumulative realised trading result (money, cash-flow neutral). */
  pnlDrawdown: DrawdownResult;
  performance: PerformanceReport;
  series: CapitalPoint[];
  quality: Quality;
}

/**
 * Cash-flow-adjusted capital evolution of trading account(s).
 * Never compares start and end balances: every euro is attributed to deposits,
 * withdrawals, bonus or trading.
 */
export function tradingCapital(input: CapitalInput): CapitalSummary {
  const scope = new Set(input.accountIds);
  const R = input.currency;
  const txs = sortTransactions(input.transactions.filter((t) => t.occurredAt.getTime() <= input.asOf.getTime()));
  const effects = new Map(scopeEffects(txs, scope, { baseCurrency: input.baseCurrency }).map((e) => [e.transaction.id, e]));
  let quality: Quality = OK;

  /** Unconvertible amounts are never counted as zero: they invalidate the balance-based figures. */
  let conversionFailures = 0;
  const convert = (amount: Dec, currency: string, at: Date): Dec | null => {
    if (currency === R) return amount;
    const c = input.fx.convert(amount, currency, R, localDateOf(at, input.timeZone));
    if (c.value === null) {
      conversionFailures++;
      quality = mergeQuality(quality, asEstimated(c.quality));
      return null;
    }
    quality = mergeQuality(quality, c.quality);
    if (!quality.issues.some((i) => i.code === 'CONVERTED_AT_TRANSACTION_RATE')) {
      quality = mergeQuality(quality, qualityIssue('CONVERTED_AT_TRANSACTION_RATE', 'ESTIMATED', `Amounts in other currencies converted to ${R} at each transaction date.`));
    }
    return c.value;
  };

  let balance = ZERO;
  let credit = ZERO;
  let deposits = ZERO;
  let withdrawals = ZERO;
  let thirdParty = ZERO;
  let bonusReceived = ZERO;
  let bonusRemoved = ZERO;
  let bonusConverted = ZERO;
  let grossPnl = ZERO;
  let commissions = ZERO;
  let swaps = ZERO;
  let otherPerf = ZERO;
  let unexplained = ZERO;
  const series: CapitalPoint[] = [];
  const flows: Array<{ at: Date; amount: Dec; valueBefore: Valued<Dec> }> = [];
  let peak = { at: null as Date | null, balance: ZERO, deposits: ZERO, withdrawals: ZERO, thirdParty: ZERO, realized: ZERO };

  const flatOrUnknown = (at: Date): Quality | null => {
    const open = input.openPositionsAt?.(at);
    if (open === true) {
      return qualityIssue('FLOW_WITH_OPEN_POSITIONS', 'ESTIMATED', `A deposit/withdrawal on ${localDateOf(at, input.timeZone)} happened with open positions: its valuation excludes their floating P&L.`);
    }
    return null;
  };

  for (const tx of txs) {
    // Broker credit movements on scope accounts (bonus credited / removed / converted)
    let creditDelta = ZERO;
    for (const l of tx.lines) {
      if (l.kind === 'CREDIT' && l.accountId && scope.has(l.accountId)) creditDelta = creditDelta.plus(convert(l.amount, l.currency, tx.occurredAt) ?? ZERO);
    }
    if (!creditDelta.isZero()) {
      if (tx.type === 'BONUS_CONVERSION') bonusConverted = bonusConverted.plus(creditDelta.negated());
      else if (creditDelta.greaterThan(0)) bonusReceived = bonusReceived.plus(creditDelta);
      else bonusRemoved = bonusRemoved.plus(creditDelta.negated());
      credit = credit.plus(creditDelta);
    }

    const e = effects.get(tx.id);
    let kind: CapitalEventKind = creditDelta.isZero() ? 'OTHER' : 'BONUS';
    if (e) {
      let flowAmount = ZERO;
      for (const c of e.components) {
        const amount = convert(c.amount, c.currency, tx.occurredAt);
        if (amount === null) continue;
        switch (c.flowClass) {
          case 'EXTERNAL':
            if (amount.greaterThan(0)) deposits = deposits.plus(amount);
            else withdrawals = withdrawals.plus(amount.negated());
            flowAmount = flowAmount.plus(amount);
            kind = amount.greaterThan(0) ? 'DEPOSIT' : 'WITHDRAWAL';
            break;
          case 'THIRD_PARTY':
            thirdParty = thirdParty.plus(amount);
            flowAmount = flowAmount.plus(amount);
            kind = 'BONUS';
            break;
          case 'UNEXPLAINED':
            unexplained = unexplained.plus(amount);
            kind = 'ADJUSTMENT';
            break;
          case 'PERFORMANCE':
            if (c.bucket === 'TRADING_PNL') grossPnl = grossPnl.plus(amount);
            else if (c.bucket === 'TRADING_COMMISSION') commissions = commissions.plus(amount);
            else if (c.bucket === 'TRADING_SWAP') swaps = swaps.plus(amount);
            else otherPerf = otherPerf.plus(amount);
            if (kind === 'OTHER') kind = c.bucket === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'TRADING';
            break;
        }
      }
      if (!flowAmount.isZero()) {
        const q = flatOrUnknown(tx.occurredAt);
        flows.push({ at: tx.occurredAt, amount: flowAmount, valueBefore: { value: balance, quality: q ?? OK } });
        if (q) quality = mergeQuality(quality, q);
      }
      for (const [c, a] of e.inScope.entries()) balance = balance.plus(convert(a, c, tx.occurredAt) ?? ZERO);
    }

    const realized = grossPnl.plus(commissions).plus(swaps).plus(otherPerf).plus(unexplained);
    if (e || !creditDelta.isZero()) {
      series.push({
        at: tx.occurredAt,
        transactionId: tx.id,
        kind,
        balance,
        credit,
        cumulativeDeposits: deposits,
        cumulativeWithdrawals: withdrawals,
        netExternalCapital: deposits.minus(withdrawals),
        cumulativeThirdParty: thirdParty,
        cumulativeRealized: realized,
      });
    }
    if (balance.greaterThan(peak.balance) || peak.at === null) {
      peak = { at: tx.occurredAt, balance, deposits, withdrawals, thirdParty, realized };
    }
  }

  // ---- unrealised at asOf ----------------------------------------------------------------
  const open = input.openPositionsAt?.(input.asOf);
  let unrealized: Valued<Dec>;
  const snap = input.snapshots
    .filter((s) => scope.has(s.accountId) && s.at.getTime() <= input.asOf.getTime() && (s.unrealized != null || s.equity != null))
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (open === false) {
    unrealized = valued(ZERO);
  } else if (snap && scope.size === 1) {
    let q: Quality = OK;
    let u: Dec;
    if (snap.unrealized != null) {
      u = snap.unrealized;
    } else {
      // equity − balance − credit; fields absent from the statement come from the ledger at that time.
      const atSnap = computeBalances(txs, { asOf: snap.at, accountIds: scope }).get(snap.accountId);
      const bal = snap.balance ?? atSnap?.cash.get(snap.currency) ?? ZERO;
      const cred = snap.credit ?? atSnap?.credit.get(snap.currency) ?? ZERO;
      if (snap.balance == null) q = mergeQuality(q, qualityIssue('SNAPSHOT_BALANCE_FROM_LEDGER', 'ESTIMATED', 'The snapshot has no balance; the ledger balance at that time was used.'));
      if (snap.credit == null && !cred.isZero()) q = mergeQuality(q, qualityIssue('SNAPSHOT_CREDIT_FROM_LEDGER', 'ESTIMATED', 'The snapshot has no credit; the ledger credit at that time was used.'));
      u = snap.equity!.minus(bal).minus(cred);
    }
    const lastActivity = txs.filter((t) => effects.has(t.id)).at(-1)?.occurredAt;
    if (lastActivity && lastActivity.getTime() > snap.at.getTime()) {
      q = mergeQuality(q, qualityIssue('OPEN_PNL_STALE_SNAPSHOT', 'ESTIMATED', `Floating P&L from the snapshot of ${localDateOf(snap.at, input.timeZone)}; trades were booked since.`));
    }
    const ageDays = (input.asOf.getTime() - snap.at.getTime()) / 86_400_000;
    if (ageDays > (input.snapshotStaleAfterDays ?? 31)) {
      q = mergeQuality(q, qualityIssue('OPEN_PNL_STALE', 'STALE', `Floating P&L comes from a snapshot ${Math.floor(ageDays)} days old.`));
    }
    const v = convert(u, snap.currency, input.asOf);
    unrealized = v === null ? { value: null, quality: { ...q, status: 'MISSING' } } : { value: v, quality: q };
  } else if (open === true) {
    unrealized = missing('OPEN_PNL_UNKNOWN', 'Positions are open but no floating P&L was recorded (add an account snapshot).');
  } else {
    unrealized = { value: ZERO, quality: qualityIssue('ASSUMED_FLAT', 'ESTIMATED', 'No open-position information: assumed flat (no floating P&L).') };
  }

  const realizedNet = grossPnl.plus(commissions).plus(swaps).plus(otherPerf).plus(unexplained);
  let personalEquity: Valued<Dec> =
    unrealized.value === null
      ? { value: balance, quality: atLeast(mergeQuality(asEstimated(unrealized.quality), qualityIssue('EXCLUDES_OPEN_PNL', 'ESTIMATED', 'Excludes floating P&L of open positions.')), 'ESTIMATED') }
      : { value: balance.plus(unrealized.value), quality: unrealized.quality };
  let netTradingPerformance: Valued<Dec> =
    unrealized.value === null ? { value: null, quality: unrealized.quality } : { value: realizedNet.plus(unrealized.value), quality: unrealized.quality };
  if (conversionFailures > 0) {
    const issue = qualityIssue('CONVERSION_MISSING', 'MISSING', `${conversionFailures} amount(s) could not be converted to ${R}: balance and performance cannot be computed.`);
    personalEquity = { value: null, quality: mergeQuality(personalEquity.quality, issue) };
    netTradingPerformance = { value: null, quality: mergeQuality(netTradingPerformance.quality, issue) };
  }
  const equity: Valued<Dec> = personalEquity.value === null ? personalEquity : { value: personalEquity.value.plus(credit), quality: personalEquity.quality };
  const reconciliationDifference =
    netTradingPerformance.value === null || personalEquity.value === null
      ? null
      : personalEquity.value.minus(deposits.minus(withdrawals)).minus(thirdParty).minus(netTradingPerformance.value);

  if (unexplained.isZero() === false) {
    quality = mergeQuality(quality, qualityIssue('UNEXPLAINED_ADJUSTMENTS', 'ESTIMATED', `Includes ${unexplained.toFixed(2)} ${R} of unexplained reconciliation adjustments.`));
  }
  if (!thirdParty.isZero()) {
    quality = mergeQuality(quality, qualityIssue('THIRD_PARTY_FUNDS', 'OK', `${thirdParty.toFixed(2)} ${R} of bonus/third-party money became own balance: excluded from performance.`));
  }

  const start = series[0]?.at ?? input.asOf;
  const startBefore = new Date(start.getTime() - 1);
  const performance = analyzePerformance({
    start: startBefore,
    end: input.asOf,
    startValue: valued(ZERO),
    endValue: personalEquity,
    flows,
  });

  const pnlSeries = series.map((p) => ({ at: p.at, value: p.cumulativeRealized }));
  if (series.length > 0) pnlSeries.unshift({ at: startBefore, value: ZERO });

  return {
    currency: R,
    deposits,
    withdrawals,
    netExternalCapital: deposits.minus(withdrawals),
    bonus: { received: bonusReceived, removed: bonusRemoved, convertedToCash: bonusConverted, current: credit },
    otherThirdParty: thirdParty.minus(bonusConverted),
    realized: { grossPnl, commissions, swaps, otherPerformance: otherPerf, unexplained, net: realizedNet },
    unrealized,
    balance,
    equity,
    personalEquity,
    netTradingPerformance,
    reconciliationDifference,
    sincePeak: {
      peakAt: peak.at,
      peakBalance: peak.balance,
      tradingResult: realizedNet.minus(peak.realized),
      deposits: deposits.minus(peak.deposits),
      withdrawals: withdrawals.minus(peak.withdrawals),
      thirdParty: thirdParty.minus(peak.thirdParty),
    },
    pnlDrawdown: drawdown(pnlSeries, 'ABSOLUTE'),
    performance,
    series,
    quality: mergeQuality(quality, performance.quality),
  };
}
