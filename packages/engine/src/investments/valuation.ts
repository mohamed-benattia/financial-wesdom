import type { AccountInfo, AccountSnapshot } from '../accounts/types';
import { asEstimated, combineValued, strictSumValued } from '../core/aggregate';
import { type Dec, ZERO, dec } from '../core/decimal';
import { type LocalDate, diffDays, localDateOf } from '../core/dates';
import { EngineError } from '../core/errors';
import { MoneyBag } from '../core/money-bag';
import { type Quality, type Valued, OK, atLeast, mergeQuality, missing, qualityIssue, valued } from '../core/quality';
import type { FxTable } from '../fx/fx-table';
import { computeBalances } from '../ledger/balances';
import type { LedgerTransaction } from '../ledger/types';
import type { Position } from './lots';

export type AssetClass =
  | 'STOCK'
  | 'ETF'
  | 'FUND' // incl. FCPE (e.g. Amundi Actions Internationales ESR-F)
  | 'CRYPTO'
  | 'BOND'
  | 'CASH_EQUIVALENT'
  | 'COMMODITY'
  | 'REAL_ESTATE'
  | 'OTHER';

export interface AssetInfo {
  id: string;
  symbol: string;
  name: string;
  assetClass: AssetClass;
  /** Quote currency of prices. */
  currency: string;
}

export interface PriceQuote {
  assetId: string;
  date: LocalDate;
  price: Dec;
  currency: string;
  source?: string;
}

export interface PriceTableOptions {
  /** Default freshness threshold in days. Default 7. */
  staleAfterDays?: number;
  /** Per-asset-class thresholds (crypto trades daily, FCPE may be priced weekly). */
  staleAfterDaysByClass?: Partial<Record<AssetClass, number>>;
  assetClassOf?: (assetId: string) => AssetClass | undefined;
}

export interface PriceLookup {
  price: Dec;
  currency: string;
  asOf: LocalDate;
}

/** Latest price on or before a date; never a future price; STALE/MISSING flagged. */
export class PriceTable {
  private readonly series = new Map<string, PriceQuote[]>();
  private readonly options: PriceTableOptions;

  constructor(quotes: Iterable<PriceQuote> = [], options: PriceTableOptions = {}) {
    this.options = options;
    for (const q of quotes) this.add(q);
  }

  add(q: PriceQuote): void {
    if (q.price.lessThan(0)) throw new EngineError('INVALID_PRICE', `Negative price for ${q.assetId} on ${q.date}`);
    const list = this.series.get(q.assetId) ?? [];
    const i = list.findIndex((x) => x.date >= q.date);
    if (i === -1) list.push(q);
    else if (list[i]!.date === q.date) list[i] = q;
    else list.splice(i, 0, q);
    this.series.set(q.assetId, list);
  }

  get(assetId: string, date: LocalDate): Valued<PriceLookup> {
    const list = this.series.get(assetId);
    let found: PriceQuote | undefined;
    if (list) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i]!.date <= date) {
          found = list[i];
          break;
        }
      }
    }
    if (!found) {
      return missing('PRICE_MISSING', `No price for ${assetId} on or before ${date}`, { assetId, date });
    }
    const cls = this.options.assetClassOf?.(assetId);
    const threshold = (cls && this.options.staleAfterDaysByClass?.[cls]) ?? this.options.staleAfterDays ?? 7;
    const age = diffDays(found.date, date);
    const quality: Quality =
      age > threshold
        ? qualityIssue('PRICE_STALE', 'STALE', `Price of ${assetId} is ${age} days old (${found.date})`, { assetId, asOf: found.date, ageDays: age })
        : OK;
    return { value: { price: found.price, currency: found.currency, asOf: found.date }, quality };
  }

  latestDate(assetId: string): LocalDate | null {
    const list = this.series.get(assetId);
    return list && list.length > 0 ? list[list.length - 1]!.date : null;
  }
}

export interface PositionValuation {
  accountId: string;
  assetId: string;
  quantity: Dec;
  costCurrency: string | null;
  cost: Dec;
  costBase: Dec | null;
  averageCost: Dec | null;
  price: Valued<PriceLookup>;
  /** quantity × price, in the price currency. */
  marketValueLocal: Valued<Dec>;
  /** In the base currency at the valuation-date FX rate. */
  marketValueBase: Valued<Dec>;
  /** marketValueLocal − cost (only when cost and price share a currency). */
  unrealizedLocal: Valued<Dec>;
  /** marketValueBase − costBase (includes FX effect). */
  unrealizedBase: Valued<Dec>;
  realized: Dec;
  realizedBase: Dec | null;
  quality: Quality;
}

/** Value one position. A closed position (quantity 0) needs no price. */
export function valuePosition(
  position: Position,
  prices: PriceTable,
  fx: FxTable,
  date: LocalDate,
  baseCurrency: string,
): PositionValuation {
  const positionQuality: Quality = { status: position.status, issues: position.issues };
  const base = {
    accountId: position.accountId,
    assetId: position.assetId,
    quantity: position.quantity,
    costCurrency: position.currency,
    cost: position.cost,
    costBase: position.costBase,
    averageCost: position.averageCost,
    realized: position.realized,
    realizedBase: position.realizedBase,
  };
  if (position.quantity.isZero()) {
    const zero = valued(ZERO);
    return {
      ...base,
      price: missing('NOT_NEEDED', 'Position is closed'),
      marketValueLocal: zero,
      marketValueBase: zero,
      unrealizedLocal: zero,
      unrealizedBase: zero,
      quality: positionQuality,
    };
  }
  const price = prices.get(position.assetId, date);
  const mvLocal: Valued<Dec> =
    price.value === null ? { value: null, quality: price.quality } : { value: position.quantity.times(price.value.price), quality: price.quality };
  const mvBase: Valued<Dec> =
    mvLocal.value === null || price.value === null
      ? { value: null, quality: mvLocal.quality }
      : (() => {
          const c = fx.convert(mvLocal.value, price.value.currency, baseCurrency, date);
          return { value: c.value, quality: mergeQuality(mvLocal.quality, c.quality) };
        })();
  const unrealizedLocal: Valued<Dec> =
    mvLocal.value === null || price.value === null
      ? { value: null, quality: mvLocal.quality }
      : position.currency === price.value.currency
        ? { value: mvLocal.value.minus(position.cost), quality: mergeQuality(mvLocal.quality, positionQuality) }
        : missing('CURRENCY_MISMATCH', `Cost in ${position.currency}, price in ${price.value.currency}: see base-currency figures`);
  const unrealizedBase: Valued<Dec> =
    position.costBase === null
      ? missing('COST_BASE_MISSING', `Cost basis of ${position.assetId} unknown in ${baseCurrency}`)
      : combineValued(mvBase, valued(position.costBase, positionQuality), (mv, cost) => mv.minus(cost));
  // Quantity problems (oversell, unknown-cost units) make the market value itself doubtful.
  const mvBaseWithPosition: Valued<Dec> =
    mvBase.value === null ? mvBase : { value: mvBase.value, quality: mergeQuality(mvBase.quality, asEstimated(positionQuality)) };
  return {
    ...base,
    price,
    marketValueLocal: mvLocal,
    marketValueBase: mvBaseWithPosition,
    unrealizedLocal,
    unrealizedBase,
    quality: mergeQuality(positionQuality, mvBase.quality),
  };
}

export interface AccountValuation {
  accountId: string;
  at: Date;
  date: LocalDate;
  /** Cash per currency (your money). */
  cash: MoneyBag;
  cashBase: Valued<Dec>;
  /** Broker credit per currency (NOT your money). */
  credit: MoneyBag;
  creditBase: Valued<Dec>;
  holdings: PositionValuation[];
  holdingsBase: Valued<Dec>;
  /** Unrealised P&L of open CFD positions (trading accounts). */
  openPnlBase: Valued<Dec>;
  /** Value counted in net worth: excludes broker credit. */
  personalValueBase: Valued<Dec>;
  /** Broker-style equity incl. credit (trading accounts). */
  equityWithCreditBase: Valued<Dec>;
  /** Snapshot used (SNAPSHOT mode / CFD unrealised), if any. */
  snapshotUsed: AccountSnapshot | null;
  quality: Quality;
}

export interface ValueAccountInput {
  account: AccountInfo;
  /** Ledger transactions (at least those touching this account). */
  transactions: Iterable<LedgerTransaction>;
  /** Positions of this account replayed as of `at`. */
  positions: Position[];
  snapshots: AccountSnapshot[];
  prices: PriceTable;
  fx: FxTable;
  at: Date;
  timeZone: string;
  baseCurrency: string;
  /** Trading accounts: whether CFD positions are open at `at` (null = unknown). */
  hasOpenPositions?: boolean | null;
  /** Snapshots older than this are STALE. Default 31 days. */
  snapshotStaleAfterDays?: number;
}

/** Value of one account at an instant, in the base currency, with explicit data quality. */
export function valueAccount(input: ValueAccountInput): AccountValuation {
  const { account, at, baseCurrency, fx } = input;
  const date = localDateOf(at, input.timeZone);
  const scope = new Set([account.id]);
  const balancesAt = (when: Date) => computeBalances(input.transactions, { asOf: when, accountIds: scope }).get(account.id);
  const balances = balancesAt(at);
  const cash = balances?.cash ?? new MoneyBag();
  const credit = balances?.credit ?? new MoneyBag();
  const assetBook = balances?.assetBook ?? new MoneyBag();
  /** Strict: MISSING if any currency of the bag cannot be converted. */
  const toBase = (bag: MoneyBag, label: string): Valued<Dec> =>
    strictSumValued(
      bag.entries().map(([c, a]) => fx.convert(a, c, baseCurrency, date)),
      label,
    );
  const cashBase = toBase(cash, `${account.name} cash`);
  const creditBase = toBase(credit, `${account.name} credit`);

  const holdings =
    account.valuationMode === 'HOLDINGS'
      ? input.positions.filter((p) => p.accountId === account.id).map((p) => valuePosition(p, input.prices, fx, date, baseCurrency))
      : [];
  const holdingsBase = strictSumValued(
    holdings.filter((h) => !h.quantity.isZero()).map((h) => h.marketValueBase),
    `${account.name} holdings`,
  );

  const snapshots = input.snapshots
    .filter((s) => s.accountId === account.id && s.at.getTime() <= at.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const staleAfter = input.snapshotStaleAfterDays ?? 31;
  const ageDays = (snap: AccountSnapshot) => (at.getTime() - snap.at.getTime()) / 86_400_000;

  let openPnlBase: Valued<Dec> = valued(ZERO);
  let personalValueBase: Valued<Dec>;
  let snapshotUsed: AccountSnapshot | null = null;

  if (account.valuationMode === 'SNAPSHOT') {
    // Book value = cash contributed + consideration of units bought/opened in the plan.
    const book = cash.clone().addBag(assetBook);
    const bookBase = toBase(book, `${account.name} book value`);
    const snap = [...snapshots].reverse().find((s) => s.marketValue !== null && s.marketValue !== undefined) ?? null;
    if (!snap) {
      personalValueBase =
        bookBase.value === null
          ? bookBase
          : {
              value: bookBase.value,
              quality: atLeast(
                mergeQuality(bookBase.quality, qualityIssue('NO_VALUATION_SNAPSHOT', 'ESTIMATED', `${account.name}: no statement value recorded — valued at net contributions (book value).`)),
                'ESTIMATED',
              ),
            };
    } else {
      snapshotUsed = snap;
      // Roll forward: statement value + money and units booked after the statement.
      const before = balancesAt(snap.at);
      const bookAtSnap = (before?.cash ?? new MoneyBag()).clone().addBag(before?.assetBook ?? new MoneyBag());
      const since = book.clone().addBag(bookAtSnap.negate());
      const snapValue = fx.convert(snap.marketValue!, snap.currency, baseCurrency, date);
      const sinceBase = toBase(since, 'flows since statement');
      let q = mergeQuality(snapValue.quality, sinceBase.quality);
      if (!since.isZero()) {
        q = atLeast(mergeQuality(q, qualityIssue('ROLLED_FORWARD', 'ESTIMATED', `${account.name}: last statement ${localDateOf(snap.at, input.timeZone)} + later contributions (market moves since then not included).`)), 'ESTIMATED');
      }
      const age = Math.floor(ageDays(snap));
      if (age > staleAfter) {
        q = mergeQuality(q, qualityIssue('SNAPSHOT_STALE', 'STALE', `${account.name}: last statement value is ${age} days old.`, { ageDays: age }));
      }
      personalValueBase = combineValued({ value: snapValue.value, quality: q }, sinceBase, (a, b) => a.plus(b));
    }
  } else {
    if (account.isTrading) {
      const open = input.hasOpenPositions;
      const snap = [...snapshots].reverse().find((s) => s.unrealized != null || s.equity != null) ?? null;
      if (open === false) {
        openPnlBase = valued(ZERO);
      } else if (snap) {
        snapshotUsed = snap;
        let q: Quality = OK;
        let unrealized: Dec;
        if (snap.unrealized != null) {
          unrealized = snap.unrealized;
        } else {
          // equity − balance − credit; fields absent from the statement come from the ledger at that time.
          const atSnap = balancesAt(snap.at);
          let balance = snap.balance ?? null;
          let creditAtSnap = snap.credit ?? null;
          if (balance === null) {
            balance = atSnap?.cash.get(snap.currency) ?? ZERO;
            q = mergeQuality(q, qualityIssue('SNAPSHOT_BALANCE_FROM_LEDGER', 'ESTIMATED', `${account.name}: the snapshot has no balance; the ledger balance at that time was used.`));
          }
          if (creditAtSnap === null) {
            creditAtSnap = atSnap?.credit.get(snap.currency) ?? ZERO;
            if (!creditAtSnap.isZero()) {
              q = mergeQuality(q, qualityIssue('SNAPSHOT_CREDIT_FROM_LEDGER', 'ESTIMATED', `${account.name}: the snapshot has no credit; the ledger credit at that time was used.`));
            }
          }
          unrealized = snap.equity!.minus(balance).minus(creditAtSnap);
        }
        const conv = fx.convert(unrealized, snap.currency, baseCurrency, date);
        q = mergeQuality(q, conv.quality);
        const age = ageDays(snap);
        if (age > staleAfter) {
          q = mergeQuality(q, qualityIssue('OPEN_PNL_STALE', 'STALE', `${account.name}: floating P&L comes from a snapshot ${Math.floor(age)} days old.`));
        } else if (age > 1) {
          q = atLeast(mergeQuality(q, qualityIssue('OPEN_PNL_FROM_OLD_SNAPSHOT', 'ESTIMATED', `${account.name}: unrealised P&L from snapshot ${localDateOf(snap.at, input.timeZone)}.`)), 'ESTIMATED');
        }
        openPnlBase = conv.value === null ? { value: null, quality: { ...q, status: 'MISSING' } } : { value: conv.value, quality: q };
      } else if (open === true) {
        openPnlBase = missing('OPEN_PNL_UNKNOWN', `${account.name}: open positions without a recorded floating P&L.`);
      } else {
        openPnlBase = { value: ZERO, quality: qualityIssue('ASSUMED_FLAT', 'ESTIMATED', `${account.name}: no open-position information — assumed flat (no floating P&L).`) };
      }
    }
    const parts: Valued<Dec>[] = [cashBase];
    if (holdings.some((h) => !h.quantity.isZero())) parts.push(holdingsBase);
    if (openPnlBase.value !== null) parts.push(openPnlBase);
    personalValueBase = strictSumValued(parts, account.name);
    if (openPnlBase.value === null && personalValueBase.value !== null) {
      // The balance is known; only the floating P&L of open positions is not.
      personalValueBase = {
        value: personalValueBase.value,
        quality: atLeast(
          mergeQuality(personalValueBase.quality, asEstimated(openPnlBase.quality), qualityIssue('EXCLUDES_OPEN_PNL', 'ESTIMATED', `${account.name}: value excludes unrealised P&L of open positions.`)),
          'ESTIMATED',
        ),
      };
    }
  }

  const equityWithCreditBase = combineValued(personalValueBase, creditBase, (a, b) => a.plus(b));
  if (account.type === 'LIABILITY' && personalValueBase.value !== null && personalValueBase.value.greaterThan(0)) {
    personalValueBase = {
      value: personalValueBase.value,
      quality: mergeQuality(personalValueBase.quality, qualityIssue('LIABILITY_POSITIVE', 'OK', `${account.name}: liability with a positive balance.`)),
    };
  }

  return {
    accountId: account.id,
    at,
    date,
    cash,
    cashBase,
    credit,
    creditBase,
    holdings,
    holdingsBase,
    openPnlBase,
    personalValueBase,
    equityWithCreditBase,
    snapshotUsed,
    quality: personalValueBase.quality,
  };
}

/** Convenience for tests and simple cases. */
export function price(assetId: string, date: LocalDate, value: string | number, currency: string): PriceQuote {
  return { assetId, date, price: dec(value), currency };
}
