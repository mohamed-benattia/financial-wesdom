import { asc, isNull } from 'drizzle-orm';
import { SegmentedBar } from '@/components/charts/segmented-bar';
import { AssetDialog, InvestmentDialog, PricesDialog } from '@/components/investments/investment-dialogs';
import { Money, Num, Pct } from '@/components/money';
import { EmptyState, PageHeader } from '@/components/page';
import { QualityBadge } from '@/components/quality';
import { StatTile } from '@/components/stat-tile';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { formatDate } from '@/lib/format';
import { readContext } from '@/server/auth/dal';
import { assets } from '@/server/db/schema';
import { investmentsOverview } from '@/server/queries/investments';
import { loadPortfolio, valuePortfolio } from '@/server/queries/portfolio';
import { latestPrices } from '@/server/services/investments';

export const metadata = { title: 'Investments' };

const CLASS_LABEL: Record<string, string> = { STOCK: 'Stocks', ETF: 'ETFs', FUND: 'Funds & employee plans', CRYPTO: 'Crypto', BOND: 'Bonds', CASH: 'Cash in investment accounts', CASH_EQUIVALENT: 'Money market', COMMODITY: 'Commodities', REAL_ESTATE: 'Real estate', OTHER: 'Other' };

export default async function InvestmentsPage() {
  const ctx = await readContext();
  const pc = await loadPortfolio(ctx.db);
  const pv = valuePortfolio(pc, ctx.now);
  const o = investmentsOverview(pc, pv);
  const [assetRows, last] = await Promise.all([ctx.db.select().from(assets).where(isNull(assets.archivedAt)).orderBy(asc(assets.symbol)), latestPrices(ctx.db)]);
  const lastBy = new Map(last.map((l) => [l.assetId, l.date]));
  const assetOptions = assetRows.map((a) => ({ id: a.id, symbol: a.symbol, name: a.name, currency: a.currency, assetClass: a.assetClass, coingeckoId: a.coingeckoId, lastPriceDate: lastBy.get(a.id) ?? null }));
  const { locale, baseCurrency } = pc.settings;

  return (
    <>
      <PageHeader
        title="Long-term investments"
        description="Kept separate from savings and trading. Cost basis uses PMP (weighted average) or FIFO per account; unrealised and realised results are never mixed."
        actions={
          <>
            <PricesDialog assets={assetOptions} />
            <AssetDialog />
            <InvestmentDialog accounts={o.accounts} assets={assetOptions} />
          </>
        }
      />
      {o.accounts.length === 0 ? (
        <EmptyState title="No long-term investment account yet">Create a PEA, securities account, crypto exchange/wallet or employee savings plan in Accounts.</EmptyState>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-6">
            <StatTile className="col-span-2" label="Value" value={o.totals.value.value} quality={o.totals.value.quality} info="All long-term accounts at today's prices and exchange rates (statement-valued plans included)." />
            <StatTile label="Unrealised P&L" value={o.totals.unrealized.value} tone="pnl" quality={o.totals.unrealized.quality} info="Market value − cost basis of what you still hold, in your base currency (FX effect included)." />
            <StatTile label="Realised P&L" value={o.totals.realized} tone="pnl" info="Gains/losses locked in by sales (proceeds net of fees − cost basis removed)." />
            <StatTile label="Dividends & interest" value={o.totals.income} tone="pnl" footer={o.totals.costs !== '0' ? <>fees <Money value={o.totals.costs} tone="pnl" /></> : undefined} />
            <StatTile label="Net result since start" value={o.performance.netPnl.value} tone="pnl" quality={o.performance.netPnl.quality} info="Value − money you put in (contributions − withdrawals)." footer={<>TWR <Pct value={o.performance.twr.value} tone="pnl" /> · XIRR <Pct value={o.performance.xirr.value} tone="pnl" /></>} />
          </div>

          <div className="mb-6">
            <SegmentedBar
              title="Allocation by asset class"
              description="Share of long-term investments."
              currency={baseCurrency}
              parts={o.allocation.map((a) => ({ key: a.key, label: CLASS_LABEL[a.key] ?? a.key, value: a.value, share: a.share }))}
            />
          </div>

          <Card className="mb-6">
            <CardHeader title="Holdings" description="Quantity × latest price. Stale or missing prices are flagged, never assumed." />
            <CardBody className="px-0 sm:px-2">
              {o.holdings.length === 0 ? (
                <EmptyState title="No holdings yet">Record your existing positions with “Buy / sell… → Existing position”, using your average purchase price (PRU).</EmptyState>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Asset</Th>
                      <Th numeric>Quantity</Th>
                      <Th numeric className="hidden md:table-cell">PRU</Th>
                      <Th numeric className="hidden sm:table-cell">Price</Th>
                      <Th numeric>Value</Th>
                      <Th numeric>Unrealised</Th>
                      <Th numeric className="hidden lg:table-cell">Realised</Th>
                      <Th numeric className="hidden lg:table-cell">Weight</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.holdings.map((h) => (
                      <Tr key={`${h.accountId}-${h.assetId}`}>
                        <Td>
                          <div className="flex flex-col">
                            <span className="font-medium text-ink">{h.symbol}</span>
                            <span className="text-[11px] text-muted">{h.name} · {h.accountName}</span>
                          </div>
                        </Td>
                        <Td numeric><Num value={h.quantity} maxDecimals={8} /></Td>
                        <Td numeric className="hidden md:table-cell">{h.averageCost ? <Money value={h.averageCost} currency={h.costCurrency ?? undefined} /> : '—'}</Td>
                        <Td numeric className="hidden sm:table-cell">
                          {h.price ? (
                            <span className="flex flex-col items-end">
                              <Money value={h.price} currency={h.priceCurrency ?? undefined} />
                              <span className="text-[10px] text-muted">{h.priceDate ? formatDate(h.priceDate, { locale }) : ''}</span>
                            </span>
                          ) : (
                            <span className="text-negative">no price</span>
                          )}
                        </Td>
                        <Td numeric>
                          <span className="inline-flex items-center gap-1">
                            <QualityBadge quality={h.marketValue.quality} compact />
                            <Money value={h.marketValue.value} />
                          </span>
                        </Td>
                        <Td numeric>
                          <span className="flex flex-col items-end">
                            <Money value={h.unrealized.value} tone="pnl" />
                            {h.unrealizedPct ? <Pct value={h.unrealizedPct} tone="pnl" className="text-[11px]" /> : null}
                          </span>
                        </Td>
                        <Td numeric className="hidden lg:table-cell"><Money value={h.realizedBase} tone="pnl" /></Td>
                        <Td numeric className="hidden lg:table-cell"><Pct value={h.weight} /></Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </CardBody>
          </Card>

          {o.plans.length ? (
            <Card>
              <CardHeader title="Statement-valued plans" description="PEG / PERCOL valued from your last statement plus later contributions. Record a statement on the account to update." />
              <CardBody className="px-0 sm:px-2">
                <Table>
                  <thead>
                    <tr>
                      <Th>Plan</Th>
                      <Th numeric>Contributed</Th>
                      <Th numeric>Value</Th>
                      <Th numeric>Gain</Th>
                      <Th numeric className="hidden sm:table-cell">Last statement</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.plans.map((p) => (
                      <Tr key={p.id}>
                        <Td className="font-medium">{p.name}</Td>
                        <Td numeric><Money value={p.contributed} /></Td>
                        <Td numeric>
                          <span className="inline-flex items-center gap-1">
                            <QualityBadge quality={p.value.quality} compact />
                            <Money value={p.value.value} />
                          </span>
                        </Td>
                        <Td numeric><Money value={p.gain} tone="pnl" /></Td>
                        <Td numeric className="hidden sm:table-cell text-ink-2">{p.lastStatement ? formatDate(p.lastStatement, { locale }) : 'none'}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </CardBody>
            </Card>
          ) : null}
        </>
      )}
    </>
  );
}
