'use client';
import { ArrowDownToLine, ArrowUpFromLine, ChevronLeft, ChevronRight, StickyNote } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useFormat } from '@/components/format-context';
import { Money } from '@/components/money';
import { formatDate, formatMoney, formatMonth, formatPercent, signOf } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { CalendarDTO, UnitDTO } from '@/server/queries/trading';

export function CalendarGrid({ calendar, month, prevHref, nextHref, units }: { calendar: CalendarDTO; month: string; prevHref: string; nextHref: string; units: UnitDTO[] }) {
  const { locale, timeZone } = useFormat();
  const [selected, setSelected] = useState<string | null>(null);
  const days = calendar.days;
  const firstWeekday = (new Date(`${days[0]!.date}T12:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const cells: Array<(typeof days)[number] | null> = [...Array.from({ length: firstWeekday }, () => null), ...days];
  while (cells.length % 7) cells.push(null);
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1 + i))));
  const localDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  const dayUnits = selected ? units.filter((u) => u.closedAt && localDay(u.closedAt) === selected) : [];
  const dayData = selected ? days.find((d) => d.date === selected) : null;
  const cur = calendar.currency;

  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="mb-3 flex items-center justify-between">
          <Link href={prevHref} className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-ink" aria-label="Previous month">
            <ChevronLeft className="size-4" />
          </Link>
          <div className="text-center">
            <p className="text-sm font-semibold capitalize text-ink">{formatMonth(month, locale)}</p>
            <p className="text-xs text-muted">
              <Money value={calendar.totals.netPnl} currency={cur} tone="pnl" /> · {calendar.totals.tradesClosed} trades · {calendar.totals.greenDays} green / {calendar.totals.redDays} red days
            </p>
          </div>
          <Link href={nextHref} className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-ink" aria-label="Next month">
            <ChevronRight className="size-4" />
          </Link>
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {weekdays.map((w) => (
            <div key={w} className="pb-1 text-center text-[11px] font-medium uppercase text-muted">
              {w}
            </div>
          ))}
          {cells.map((d, i) => {
            if (!d) return <div key={`e${i}`} />;
            const s = signOf(d.netPnl);
            const active = d.tradesClosed > 0 || d.closingFills > 0 || s !== 0;
            const flows = d.deposits !== '0' || d.withdrawals !== '0';
            return (
              <button
                key={d.date}
                type="button"
                onClick={() => setSelected(d.date === selected ? null : d.date)}
                aria-pressed={d.date === selected}
                aria-label={`${d.date}: ${active ? formatMoney(d.netPnl, { locale, currency: cur, signed: true }) : 'no trading'}`}
                className={cn(
                  'flex min-h-20 flex-col rounded-lg border p-1.5 text-left transition-colors sm:p-2',
                  d.date === selected ? 'border-accent ring-1 ring-accent' : 'border-line',
                  active && s > 0 && 'bg-positive-soft',
                  active && s < 0 && 'bg-negative-soft',
                  !active && 'bg-surface',
                )}
              >
                <span className="flex items-center justify-between text-[11px] text-muted">
                  {Number(d.date.slice(8))}
                  {d.notes.length ? <StickyNote className="size-3" /> : null}
                </span>
                {active ? (
                  <>
                    <span className={cn('mt-auto truncate text-xs font-semibold', s > 0 && 'text-positive', s < 0 && 'text-negative', s === 0 && 'text-ink-2')}>
                      {formatMoney(d.netPnl, { locale, currency: cur, signed: true, compact: true })}
                    </span>
                    <span className="truncate text-[10px] text-muted">
                      {d.tradesClosed} trade{d.tradesClosed === 1 ? '' : 's'}
                      {d.winRate !== null ? ` · ${formatPercent(d.winRate, { locale, decimals: 0 })}` : ''}
                    </span>
                  </>
                ) : null}
                {flows ? (
                  <span className="mt-auto flex gap-1 text-[10px] text-muted">
                    {d.deposits !== '0' ? <ArrowDownToLine className="size-3" aria-label="deposit" /> : null}
                    {d.withdrawals !== '0' ? <ArrowUpFromLine className="size-3" aria-label="withdrawal" /> : null}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-[11px] text-muted">P&L is booked on the day each close happens (partial closes count on their own day). Deposits/withdrawals are shown with icons and are never part of P&L.</p>
      </div>

      <aside className="rounded-xl border border-line bg-surface p-4">
        {dayData ? (
          <>
            <p className="text-sm font-semibold text-ink">{formatDate(dayData.date, { locale })}</p>
            <dl className="mt-2 grid grid-cols-2 gap-y-1 text-xs">
              <dt className="text-muted">Net P&L</dt>
              <dd className="text-right"><Money value={dayData.netPnl} currency={cur} tone="pnl" /></dd>
              <dt className="text-muted">Trades closed</dt>
              <dd className="text-right">{dayData.tradesClosed}</dd>
              <dt className="text-muted">Deposits</dt>
              <dd className="text-right"><Money value={dayData.deposits} currency={cur} /></dd>
              <dt className="text-muted">Withdrawals</dt>
              <dd className="text-right"><Money value={dayData.withdrawals} currency={cur} /></dd>
            </dl>
            {dayData.notes.length ? <div className="mt-3 rounded-lg bg-surface-2 p-2 text-xs text-ink-2">{dayData.notes.join(' · ')}</div> : null}
            <ul className="mt-3 divide-y divide-line">
              {dayUnits.map((u) => (
                <li key={u.key} className="flex items-center justify-between py-2 text-xs">
                  <span>
                    <span className="font-medium text-ink">{u.instrument}</span> {u.direction} · {u.outcome.toLowerCase()}
                  </span>
                  <Money value={u.netPnl} currency={u.currency} tone="pnl" />
                </li>
              ))}
              {dayUnits.length === 0 ? <li className="py-2 text-xs text-muted">No trade completed this day.</li> : null}
            </ul>
          </>
        ) : (
          <p className="text-sm text-muted">Click a day to see its trades, capital movements and notes.</p>
        )}
      </aside>
    </div>
  );
}
