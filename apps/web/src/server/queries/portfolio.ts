import 'server-only';
import {
  type AccountInfo,
  type AccountSnapshot,
  type AccountValuation,
  type AssetInfo,
  FxTable,
  type NetWorthResult,
  type Position,
  PriceTable,
  computeBalances,
  computeNetWorth,
  dec,
  replayPositions,
  valueAccount,
} from '@fcc/engine';
import { asc, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { accountSnapshots, accounts, assets, fills, fxRates, institutions, positions, prices } from '../db/schema';
import { type StoredTransaction, loadLedger } from '../ledger/repository';
import { type AccountRow, toAccountInfo } from '../services/accounts';
import { type AppSettings, getSettings } from '../services/reference';
import { type ValuedDTO, v } from './dto';

export interface PortfolioContext {
  settings: AppSettings;
  accounts: AccountRow[];
  infos: AccountInfo[];
  institutionNames: Map<string, string>;
  ledger: StoredTransaction[];
  snapshots: AccountSnapshot[];
  fx: FxTable;
  prices: PriceTable;
  assets: Map<string, AssetInfo>;
  /** null when the trade sub-ledger has no positions for the account (unknown). */
  openPositionsAt: (accountId: string, at: Date) => boolean | null;
}

/** Load every fact needed to value the portfolio (personal scale: a few thousand rows). */
export async function loadPortfolio(db: DbOrTx): Promise<PortfolioContext> {
  const [settings, accountRows, instRows, ledger, snapRows, priceRows, fxRows, assetRows, positionRows, fillRows] = await Promise.all([
    getSettings(db),
    db.select().from(accounts).orderBy(asc(accounts.sortOrder), asc(accounts.name)),
    db.select({ id: institutions.id, name: institutions.name }).from(institutions),
    loadLedger(db),
    db.select().from(accountSnapshots).where(isNull(accountSnapshots.deletedAt)),
    db.select().from(prices),
    db.select().from(fxRates),
    db.select().from(assets),
    db.select({ id: positions.id, accountId: positions.accountId }).from(positions).where(isNull(positions.deletedAt)),
    db.select({ positionId: fills.positionId, side: fills.side, at: fills.at, volume: fills.volume }).from(fills).innerJoin(positions, eq(positions.id, fills.positionId)).where(isNull(positions.deletedAt)),
  ]);

  const assetMap = new Map<string, AssetInfo>(
    assetRows.map((a) => [a.id, { id: a.id, symbol: a.symbol, name: a.name, assetClass: a.assetClass, currency: a.currency }]),
  );
  const st = settings.staleness;
  const priceTable = new PriceTable(
    priceRows.map((p) => ({ assetId: p.assetId, date: p.date, price: dec(p.price), currency: p.currency, source: p.source })),
    {
      staleAfterDays: st.priceDays,
      staleAfterDaysByClass: { CRYPTO: st.cryptoPriceDays, FUND: st.fundPriceDays },
      assetClassOf: (id) => assetMap.get(id)?.assetClass,
    },
  );
  const fx = new FxTable(
    fxRows.map((r) => ({ date: r.date, base: r.base, quote: r.quote, rate: dec(r.rate) })),
    { staleAfterDays: st.fxDays },
  );

  // Trade sub-ledger: open volume per position over time.
  const accountOfPosition = new Map(positionRows.map((p) => [p.id, p.accountId]));
  const fillsByAccount = new Map<string, Array<{ positionId: string; side: string; at: Date; volume: string }>>();
  for (const f of fillRows) {
    const acc = accountOfPosition.get(f.positionId);
    if (!acc) continue;
    const list = fillsByAccount.get(acc) ?? [];
    list.push(f);
    fillsByAccount.set(acc, list);
  }
  const openPositionsAt = (accountId: string, at: Date): boolean | null => {
    const list = fillsByAccount.get(accountId);
    if (!list || list.length === 0) return null;
    const net = new Map<string, ReturnType<typeof dec>>();
    for (const f of list) {
      if (f.at.getTime() > at.getTime()) continue;
      const q = dec(f.volume);
      net.set(f.positionId, (net.get(f.positionId) ?? dec(0)).plus(f.side === 'OPEN' ? q : q.negated()));
    }
    for (const q of net.values()) if (q.greaterThan(0)) return true;
    return false;
  };

  return {
    settings,
    accounts: accountRows,
    infos: accountRows.map(toAccountInfo),
    institutionNames: new Map(instRows.map((i) => [i.id, i.name])),
    ledger,
    snapshots: snapRows.map((s) => ({
      accountId: s.accountId,
      at: s.at,
      currency: s.currency,
      balance: s.balance === null ? null : dec(s.balance),
      equity: s.equity === null ? null : dec(s.equity),
      credit: s.credit === null ? null : dec(s.credit),
      unrealized: s.unrealized === null ? null : dec(s.unrealized),
      marketValue: s.marketValue === null ? null : dec(s.marketValue),
      margin: s.margin === null ? null : dec(s.margin),
      freeMargin: s.freeMargin === null ? null : dec(s.freeMargin),
      withdrawable: s.withdrawable === null ? null : dec(s.withdrawable),
    })),
    fx,
    prices: priceTable,
    assets: assetMap,
    openPositionsAt,
  };
}

export interface PortfolioValuation {
  at: Date;
  positions: Position[];
  valuations: Map<string, AccountValuation>;
  netWorth: NetWorthResult;
}

/** Value every account at `at` with the engine. */
export function valuePortfolio(pc: PortfolioContext, at: Date): PortfolioValuation {
  const methodById = new Map(pc.infos.map((a) => [a.id, a.costMethod]));
  const positionMap = replayPositions(pc.ledger, {
    methodFor: (id) => methodById.get(id) ?? 'AVERAGE_COST',
    baseCurrency: pc.settings.baseCurrency,
    fx: pc.fx,
    timeZone: pc.settings.timeZone,
    asOf: at,
  });
  const positionList = [...positionMap.values()];
  const valuations = new Map<string, AccountValuation>();
  for (const account of pc.infos) {
    valuations.set(
      account.id,
      valueAccount({
        account,
        transactions: pc.ledger,
        positions: positionList.filter((p) => p.accountId === account.id),
        snapshots: pc.snapshots,
        prices: pc.prices,
        fx: pc.fx,
        at,
        timeZone: pc.settings.timeZone,
        baseCurrency: pc.settings.baseCurrency,
        hasOpenPositions: account.isTrading ? pc.openPositionsAt(account.id, at) : false,
        snapshotStaleAfterDays: pc.settings.staleness.snapshotDays,
      }),
    );
  }
  const netWorth = computeNetWorth(pc.infos, [...valuations.values()], pc.assets, at);
  return { at, positions: positionList, valuations, netWorth };
}

export interface AccountSummaryDTO {
  id: string;
  name: string;
  type: string;
  currency: string;
  reportingClass: string;
  valuationMode: string;
  costMethod: string;
  isTrading: boolean;
  hasCredit: boolean;
  includeInNetWorth: boolean;
  institution: string | null;
  institutionId: string | null;
  purpose: string | null;
  notes: string | null;
  openedOn: string | null;
  archived: boolean;
  /** Native balances per currency (exact strings). */
  cash: Record<string, string>;
  credit: Record<string, string>;
  value: ValuedDTO;
  creditBase: ValuedDTO;
  equityWithCredit: ValuedDTO;
  openPnl: ValuedDTO;
  holdingsCount: number;
  lastSnapshotAt: string | null;
  transactionCount: number;
}

export function accountSummaries(pc: PortfolioContext, pv: PortfolioValuation): AccountSummaryDTO[] {
  const txCount = new Map<string, number>();
  for (const t of pc.ledger) {
    for (const id of new Set(t.lines.map((l) => l.accountId).filter(Boolean) as string[])) txCount.set(id, (txCount.get(id) ?? 0) + 1);
  }
  const lastSnap = new Map<string, Date>();
  for (const s of pc.snapshots) if (!lastSnap.has(s.accountId) || lastSnap.get(s.accountId)! < s.at) lastSnap.set(s.accountId, s.at);
  return pc.accounts.map((a) => {
    const val = pv.valuations.get(a.id)!;
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      currency: a.currency,
      reportingClass: a.reportingClass,
      valuationMode: a.valuationMode,
      costMethod: a.costMethod,
      isTrading: a.isTrading,
      hasCredit: a.hasCredit,
      includeInNetWorth: a.includeInNetWorth,
      institution: a.institutionId ? (pc.institutionNames.get(a.institutionId) ?? null) : null,
      institutionId: a.institutionId,
      purpose: a.purpose,
      notes: a.notes,
      openedOn: a.openedOn,
      archived: !!a.archivedAt,
      cash: val.cash.toJSON(),
      credit: val.credit.toJSON(),
      value: v(val.personalValueBase),
      creditBase: v(val.creditBase),
      equityWithCredit: v(val.equityWithCreditBase),
      openPnl: v(val.openPnlBase),
      holdingsCount: val.holdings.filter((h) => !h.quantity.isZero()).length,
      lastSnapshotAt: lastSnap.get(a.id)?.toISOString() ?? null,
      transactionCount: txCount.get(a.id) ?? 0,
    };
  });
}

export interface NetWorthDTO {
  total: ValuedDTO;
  liquidCash: ValuedDTO;
  excludedBrokerCredit: ValuedDTO;
  byReportingClass: Array<{ key: string; value: ValuedDTO; share: string | null }>;
  byAssetClass: Array<{ key: string; value: ValuedDTO; share: string | null }>;
  byAccountType: Array<{ key: string; value: ValuedDTO; share: string | null }>;
}

export function netWorthDTO(nw: NetWorthResult): NetWorthDTO {
  const items = (list: NetWorthResult['byReportingClass']) => list.map((b) => ({ key: b.key, value: v(b.value), share: b.share?.toFixed() ?? null }));
  return {
    total: v(nw.total),
    liquidCash: v(nw.liquidCash),
    excludedBrokerCredit: v(nw.excludedBrokerCredit),
    byReportingClass: items(nw.byReportingClass),
    byAssetClass: items(nw.byAssetClass),
    byAccountType: items(nw.byAccountType),
  };
}

/** Ledger cash balance of an account at an instant, in its own currency (for reconciliation). */
export function ledgerBalanceAt(pc: PortfolioContext, accountId: string, currency: string, at: Date): { cash: string; credit: string } {
  const b = computeBalances(pc.ledger, { asOf: at, accountIds: new Set([accountId]) }).get(accountId);
  return { cash: (b?.cash.get(currency) ?? dec(0)).toFixed(), credit: (b?.credit.get(currency) ?? dec(0)).toFixed() };
}
