'use client';
import { useFormat } from '@/components/format-context';
import { Money } from '@/components/money';
import { formatPercent, toChartNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { StatsDTO } from '@/server/queries/trading';

/**
 * Diverging bar list: one row per group, bars grow left (loss) or right (gain) from a shared
 * zero line; the signed figure is always printed so colour is never the only cue.
 */
export function Breakdown({ title, rows, currency, emptyText = 'Not enough data yet.' }: { title: string; rows: Array<{ key: string; stats: StatsDTO }>; currency: string; emptyText?: string }) {
  const { locale } = useFormat();
  const visible = rows.filter((r) => r.stats.count > 0);
  const max = Math.max(1, ...visible.map((r) => Math.abs(toChartNumber(r.stats.netPnl) ?? 0)));
  return (
    <section className="rounded-xl border border-line bg-surface p-4">
      <h3 className="mb-3 text-sm font-semibold text-ink">{title}</h3>
      {visible.length === 0 ? (
        <p className="text-xs text-muted">{emptyText}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {visible.map((r) => {
            const net = toChartNumber(r.stats.netPnl) ?? 0;
            const width = `${(Math.abs(net) / max) * 50}%`;
            return (
              <li key={r.key} className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto] items-center gap-3 text-xs">
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-ink" title={r.key}>
                    {r.key}
                  </span>
                  <span className="text-[11px] text-muted">
                    {r.stats.count} trade{r.stats.count === 1 ? '' : 's'} · win {formatPercent(r.stats.winRate, { locale, decimals: 0 })}
                  </span>
                </span>
                <span className="relative h-2.5 rounded-full bg-surface-2" aria-hidden="true">
                  <span className="absolute left-1/2 top-0 h-full w-px bg-[var(--axis)]" />
                  <span
                    className={cn('absolute top-0 h-full rounded-full', net >= 0 ? 'left-1/2 bg-positive' : 'right-1/2 bg-negative')}
                    style={{ width }}
                  />
                </span>
                <Money value={r.stats.netPnl} currency={currency} tone="pnl" className="tabular text-right" />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function CompareStats({ items, currency }: { items: Array<{ label: string; stats: StatsDTO; hint?: string }>; currency: string }) {
  const { locale } = useFormat();
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      {items.map((it) => (
        <div key={it.label} className="rounded-lg border border-line px-3 py-2">
          <p className="text-[11px] text-muted">{it.label}</p>
          <p className="text-sm font-semibold">
            {it.stats.count ? <Money value={it.stats.expectancy} currency={currency} tone="pnl" /> : <span className="text-muted">—</span>}
            <span className="ml-1 text-[11px] font-normal text-muted">/ trade</span>
          </p>
          <p className="text-[11px] text-muted">
            {it.stats.count} trades · win {formatPercent(it.stats.winRate, { locale, decimals: 0 })}
            {it.hint ? ` · ${it.hint}` : ''}
          </p>
        </div>
      ))}
    </div>
  );
}
