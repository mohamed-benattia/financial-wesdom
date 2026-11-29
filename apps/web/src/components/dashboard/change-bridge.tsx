'use client';
import { Money } from '@/components/money';
import { QualityBadge } from '@/components/quality';
import { InfoTip } from '@/components/ui/tooltip';
import { toChartNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ChangeDTO } from '@/server/queries/dashboard';

const ROWS: Array<{ key: keyof ChangeDTO; label: string; info: string }> = [
  { key: 'income', label: 'Income', info: 'Salary, rental income, employer contributions…' },
  { key: 'expenses', label: 'Expenses', info: 'Spending and taxes (refunds reduce it).' },
  { key: 'externalTransfers', label: 'Transfers & opening', info: 'Money from or to accounts you do not track, and balances you started with.' },
  { key: 'tradingRealized', label: 'Trading (realised)', info: 'Closed trades net of commissions and swaps. Deposits, withdrawals and bonuses are never in here.' },
  { key: 'investmentIncomeAndCosts', label: 'Dividends & interest', info: 'Dividends and interest minus investment fees, plus currency conversion results.' },
  { key: 'marketAndValuation', label: 'Market & valuation', info: 'Price moves of holdings, open trading positions and statement revaluations (the rest of the change).' },
  { key: 'thirdParty', label: 'Bonus money', info: 'Broker bonuses converted into withdrawable cash.' },
  { key: 'unexplained', label: 'Unexplained', info: 'Balance corrections recorded without a reason. Review them in Transactions.' },
];

/** Explains the change in net worth over the period, item by item (Σ items = change). */
export function ChangeBridge({ change, periodLabel }: { change: ChangeDTO; periodLabel: string }) {
  const value = (k: keyof ChangeDTO): string | null => {
    const x = change[k];
    return typeof x === 'string' ? x : x && typeof x === 'object' && 'value' in x ? (x.value as string | null) : null;
  };
  const rows = ROWS.map((r) => ({ ...r, v: value(r.key) })).filter((r) => r.key === 'income' || r.key === 'expenses' || (r.v !== null && r.v !== '0') || r.key === 'marketAndValuation');
  const max = Math.max(1, ...rows.map((r) => Math.abs(toChartNumber(r.v) ?? 0)));
  return (
    <section className="rounded-xl border border-line bg-surface px-5 py-4" aria-labelledby="bridge-title">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h2 id="bridge-title" className="text-sm font-semibold text-ink">
            What changed your net worth
          </h2>
          <p className="mt-0.5 text-xs text-muted">{periodLabel} · deposits are never counted as gains, transfers between your accounts cancel out.</p>
        </div>
        <QualityBadge quality={change.quality} />
      </div>
      <div className="mb-3 grid grid-cols-3 gap-2 text-xs">
        <div>
          <p className="text-muted">Start</p>
          <p className="text-sm font-semibold text-ink">
            <Money value={change.start.value} />
          </p>
        </div>
        <div>
          <p className="text-muted">Change</p>
          <p className="text-sm font-semibold">
            <Money value={change.change.value} tone="pnl" />
          </p>
        </div>
        <div>
          <p className="text-muted">Now</p>
          <p className="text-sm font-semibold text-ink">
            <Money value={change.end.value} />
          </p>
        </div>
      </div>
      <ul className="flex flex-col gap-2">
        {rows.map((r) => {
          const n = toChartNumber(r.v) ?? 0;
          return (
            <li key={r.key} className="grid grid-cols-[9.5rem_minmax(0,1fr)_auto] items-center gap-3 text-xs">
              <span className="flex min-w-0 items-center gap-1 text-ink-2">
                <span className="truncate">{r.label}</span>
                <InfoTip>{r.info}</InfoTip>
              </span>
              <span className="relative h-2.5 rounded-full bg-surface-2" aria-hidden="true">
                <span className="absolute left-1/2 top-0 h-full w-px bg-[var(--axis)]" />
                {r.v !== null ? <span className={cn('absolute top-0 h-full rounded-full', n >= 0 ? 'left-1/2 bg-positive' : 'right-1/2 bg-negative')} style={{ width: `${(Math.abs(n) / max) * 50}%` }} /> : null}
              </span>
              {r.v === null ? <span className="text-right text-negative">missing data</span> : <Money value={r.v} tone="pnl" className="text-right" />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
