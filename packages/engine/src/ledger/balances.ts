import { type Dec, ZERO } from '../core/decimal';
import { MoneyBag } from '../core/money-bag';
import type { LedgerTransaction } from './types';

export interface AccountBalances {
  /** Cash per currency (your money). */
  cash: MoneyBag;
  /** Broker credit/bonus per currency (not your money). */
  credit: MoneyBag;
  /** Units held per asset id. */
  quantities: Map<string, Dec>;
  /** Net consideration paid into holdings per asset (book flow, NOT cost basis — see lots.ts). */
  netConsideration: Map<string, Dec>;
  /** Net consideration of all holdings per currency (book value of units, e.g. FCPE bought in a PEG). */
  assetBook: MoneyBag;
}

function emptyBalances(): AccountBalances {
  return { cash: new MoneyBag(), credit: new MoneyBag(), quantities: new Map(), netConsideration: new Map(), assetBook: new MoneyBag() };
}

export interface BalanceOptions {
  /** Include transactions with occurredAt <= asOf. Default: all. */
  asOf?: Date;
  /** Restrict to these accounts. Default: all accounts found. */
  accountIds?: ReadonlySet<string>;
}

/** Balances per account computed from ledger lines. Pure and order-independent. */
export function computeBalances(
  transactions: Iterable<LedgerTransaction>,
  options: BalanceOptions = {},
): Map<string, AccountBalances> {
  const out = new Map<string, AccountBalances>();
  const asOf = options.asOf?.getTime();
  for (const tx of transactions) {
    if (asOf !== undefined && tx.occurredAt.getTime() > asOf) continue;
    for (const line of tx.lines) {
      if (line.kind === 'CATEGORY' || !line.accountId) continue;
      if (options.accountIds && !options.accountIds.has(line.accountId)) continue;
      let b = out.get(line.accountId);
      if (!b) {
        b = emptyBalances();
        out.set(line.accountId, b);
      }
      if (line.kind === 'CASH') b.cash.add(line.currency, line.amount);
      else if (line.kind === 'CREDIT') b.credit.add(line.currency, line.amount);
      else if (line.kind === 'ASSET' && line.assetId && line.quantity) {
        b.quantities.set(line.assetId, (b.quantities.get(line.assetId) ?? ZERO).plus(line.quantity));
        b.netConsideration.set(line.assetId, (b.netConsideration.get(line.assetId) ?? ZERO).plus(line.amount));
        b.assetBook.add(line.currency, line.amount);
      }
    }
  }
  return out;
}

export function balancesOf(
  transactions: Iterable<LedgerTransaction>,
  accountId: string,
  asOf?: Date,
): AccountBalances {
  const opts: BalanceOptions = { accountIds: new Set([accountId]) };
  if (asOf) opts.asOf = asOf;
  return computeBalances(transactions, opts).get(accountId) ?? emptyBalances();
}
