import 'server-only';
import { type Dec, ZERO, analyzePerformance, computeBalances, localDateOf, mergeQuality, replayPositions, scopeEffects, sumValued, valueAccount } from '@fcc/engine';
import type { PortfolioContext, PortfolioValuation } from './portfolio';
import { type ValuedDTO, s, v } from './dto';

export interface HoldingDTO {
  accountId: string;
  accountName: string;
  assetId: string;
  symbol: string;
  name: string;
  assetClass: string;
  quantity: string;
  averageCost: string | null;
  costCurrency: string | null;
  costBase: string | null;
  price: string | null;
  priceCurrency: string | null;
  priceDate: string | null;
  marketValue: ValuedDTO;
  unrealized: ValuedDTO;
  unrealizedPct: string | null;
  realizedBase: string | null;
  weight: string | null;
}

export interface PlanDTO {
  id: string;
  name: string;
  value: ValuedDTO;
  /** Net contributions (book value). */
  contributed: string;
  gain: string | null;
  lastStatement: string | null;
}

export interface InvestmentsOverview {
  holdings: HoldingDTO[];
  plans: PlanDTO[];
  totals: { value: ValuedDTO; costBase: string; unrealized: ValuedDTO; realized: string; income: string; costs: string };
  allocation: Array<{ key: string; value: string; share: string | null }>;
  performance: { netPnl: ValuedDTO; twr: ValuedDTO; xirr: ValuedDTO; contributions: string; withdrawals: string; since: string | null };
  accounts: Array<{ id: string; name: string; currency: string }>;
}

/** Long-term investment accounts: everything reported under LONG_TERM. */
export function investmentsOverview(pc: PortfolioContext, pv: PortfolioValuation): InvestmentsOverview {
  const longTerm = pc.infos.filter((a) => a.reportingClass === 'LONG_TERM' && !a.archivedAt);
  const ids = new Set(longTerm.map((a) => a.id));
  const name = new Map(pc.accounts.map((a) => [a.id, a.name]));
  const base = pc.settings.baseCurrency;

  const holdings: HoldingDTO[] = [];
  for (const acc of longTerm) {
    const val = pv.valuations.get(acc.id);
    if (!val) continue;
    for (const h of val.holdings) {
      if (h.quantity.isZero() && h.realized.isZero()) continue;
      const asset = pc.assets.get(h.assetId);
      const pct =
        h.unrealizedBase.value !== null && h.costBase && h.costBase.greaterThan(0) ? h.unrealizedBase.value.div(h.costBase).toFixed() : null;
      holdings.push({
        accountId: acc.id,
        accountName: name.get(acc.id) ?? '',
        assetId: h.assetId,
        symbol: asset?.symbol ?? '?',
        name: asset?.name ?? '?',
        assetClass: asset?.assetClass ?? 'OTHER',
        quantity: h.quantity.toFixed(),
        averageCost: s(h.averageCost),
        costCurrency: h.costCurrency,
        costBase: s(h.costBase),
        price: h.price.value ? h.price.value.price.toFixed() : null,
        priceCurrency: h.price.value?.currency ?? asset?.currency ?? null,
        priceDate: h.price.value?.asOf ?? null,
        marketValue: v(h.marketValueBase),
        unrealized: v(h.unrealizedBase),
        unrealizedPct: pct,
        realizedBase: s(h.realizedBase),
        weight: null,
      });
    }
  }

  const plans: PlanDTO[] = longTerm
    .filter((a) => a.valuationMode === 'SNAPSHOT')
    .map((a) => {
      const val = pv.valuations.get(a.id)!;
      const b = computeBalances(pc.ledger, { asOf: pv.at, accountIds: new Set([a.id]) }).get(a.id);
      const contributed = (b?.cash.get(a.currency) ?? ZERO).plus(b?.assetBook.get(a.currency) ?? ZERO);
      return {
        id: a.id,
        name: a.name,
        value: v(val.personalValueBase),
        contributed: contributed.toFixed(),
        gain: val.personalValueBase.value ? val.personalValueBase.value.minus(contributed).toFixed() : null,
        lastStatement: val.snapshotUsed?.at.toISOString() ?? null,
      };
    });

  // Totals over every long-term account (cash + holdings + statement-valued plans)
  const values = longTerm.map((a) => pv.valuations.get(a.id)!.personalValueBase);
  const total = sumValued(values, 'Long-term investments');
  const holdingsValue = holdings.filter((h) => h.marketValue.value !== null).reduce((acc, h) => acc.plus(h.marketValue.value!), ZERO);
  for (const h of holdings) {
    if (h.marketValue.value !== null && holdingsValue.greaterThan(0)) h.weight = ZERO.plus(h.marketValue.value).div(holdingsValue).toFixed();
  }
  const costBase = holdings.reduce((acc, h) => (h.costBase && h.quantity !== '0' ? acc.plus(h.costBase) : acc), ZERO);
  const unrealizedParts = longTerm.flatMap((a) => pv.valuations.get(a.id)!.holdings.filter((h) => !h.quantity.isZero()).map((h) => h.unrealizedBase));
  const realized = holdings.reduce((acc, h) => (h.realizedBase ? acc.plus(h.realizedBase) : acc), ZERO);

  // Investment income / costs and performance from ledger flows
  const effects = scopeEffects(pc.ledger, ids, { baseCurrency: base });
  let income = ZERO;
  let costs = ZERO;
  const flows: Array<{ at: Date; amount: Dec }> = [];
  let flowQuality = mergeQuality();
  for (const e of effects) {
    let flow = ZERO;
    for (const c of e.components) {
      const amt =
        c.amountBase ??
        (c.currency === base ? c.amount : pc.fx.convert(c.amount, c.currency, base, localDateOf(e.transaction.occurredAt, pc.settings.timeZone)).value);
      if (amt === null) {
        flowQuality = mergeQuality(flowQuality, { status: 'ESTIMATED', issues: [{ code: 'FX_MISSING', status: 'ESTIMATED', message: `A flow in ${c.currency} has no exchange rate` }] });
        continue;
      }
      if (c.bucket === 'INVESTMENT_INCOME') income = income.plus(amt);
      if (c.bucket === 'INVESTMENT_COST') costs = costs.plus(amt);
      if (c.flowClass === 'EXTERNAL' || c.flowClass === 'THIRD_PARTY') flow = flow.plus(amt);
    }
    if (!flow.isZero()) flows.push({ at: e.transaction.occurredAt, amount: flow });
  }
  const start = flows[0]?.at;
  const methodById = new Map(pc.infos.map((a) => [a.id, a.costMethod]));
  /** Value of all long-term accounts at an instant, with the positions held AT that instant. */
  const valueAt = (at: Date) => {
    const positionsThen = [
      ...replayPositions(pc.ledger, { methodFor: (id) => methodById.get(id) ?? 'AVERAGE_COST', baseCurrency: base, fx: pc.fx, timeZone: pc.settings.timeZone, asOf: at }).values(),
    ];
    return sumValued(
      longTerm.map((a) =>
        valueAccount({
          account: a,
          transactions: pc.ledger,
          positions: positionsThen.filter((p) => p.accountId === a.id),
          snapshots: pc.snapshots,
          prices: pc.prices,
          fx: pc.fx,
          at,
          timeZone: pc.settings.timeZone,
          baseCurrency: base,
          hasOpenPositions: false,
        }).personalValueBase,
      ),
      'value',
    );
  };
  const report = start
    ? analyzePerformance({
        start: new Date(start.getTime() - 1),
        end: pv.at,
        startValue: { value: ZERO, quality: { status: 'OK', issues: [] } },
        endValue: total,
        flows: flows.map((f, i) => ({ ...f, valueBefore: i === 0 ? { value: ZERO, quality: { status: 'OK', issues: [] } } : valueAt(new Date(f.at.getTime() - 1)) })),
      })
    : null;

  // Allocation by asset class (holdings) + statement-valued plans as funds
  const alloc = new Map<string, Dec>();
  for (const h of holdings) if (h.marketValue.value) alloc.set(h.assetClass, (alloc.get(h.assetClass) ?? ZERO).plus(h.marketValue.value));
  for (const p of plans) if (p.value.value) alloc.set('FUND', (alloc.get('FUND') ?? ZERO).plus(p.value.value));
  for (const a of longTerm) {
    const cash = pv.valuations.get(a.id)!.cashBase.value;
    if (a.valuationMode === 'HOLDINGS' && cash && !cash.isZero()) alloc.set('CASH', (alloc.get('CASH') ?? ZERO).plus(cash));
  }
  const allocTotal = [...alloc.values()].reduce((a, b) => a.plus(b), ZERO);

  return {
    holdings: holdings.sort((a, b) => Number(b.marketValue.value ?? 0) - Number(a.marketValue.value ?? 0)),
    plans,
    totals: {
      value: v(total),
      costBase: costBase.toFixed(),
      unrealized: v(sumValued(unrealizedParts, 'Unrealised P&L')),
      realized: realized.toFixed(),
      income: income.toFixed(),
      costs: costs.toFixed(),
    },
    allocation: [...alloc.entries()]
      .sort((a, b) => b[1].comparedTo(a[1]))
      .map(([key, value]) => ({ key, value: value.toFixed(), share: allocTotal.greaterThan(0) ? value.div(allocTotal).toFixed() : null })),
    performance: report
      ? { netPnl: v(report.netPnl), twr: v(report.twr), xirr: v(report.xirr), contributions: report.contributions.toFixed(), withdrawals: report.withdrawals.toFixed(), since: start!.toISOString() }
      : { netPnl: { value: null, quality: flowQuality }, twr: { value: null, quality: flowQuality }, xirr: { value: null, quality: flowQuality }, contributions: '0', withdrawals: '0', since: null },
    accounts: pc.accounts.filter((a) => ids.has(a.id)).map((a) => ({ id: a.id, name: a.name, currency: a.currency })),
  };
}
