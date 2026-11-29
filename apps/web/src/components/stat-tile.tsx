'use client';
import type { ReactNode } from 'react';
import { Money, Pct } from './money';
import { type QualityDTO, QualityBadge } from './quality';
import { InfoTip } from './ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * Stat tile: label · value · optional delta vs a named period · data quality · explanation.
 * Values use proportional figures (no tabular-nums at display size).
 */
export function StatTile({
  label,
  value,
  currency,
  kind = 'money',
  tone = 'plain',
  delta,
  deltaLabel,
  quality,
  info,
  footer,
  className,
}: {
  label: string;
  value: string | null | undefined;
  currency?: string;
  kind?: 'money' | 'percent' | 'count';
  tone?: 'plain' | 'pnl';
  delta?: string | null;
  deltaLabel?: string;
  quality?: QualityDTO | null;
  info?: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1 rounded-xl border border-line bg-surface px-4 py-3', className)}>
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <span className="truncate">{label}</span>
        {info ? <InfoTip>{info}</InfoTip> : null}
        <QualityBadge quality={quality} compact className="ml-auto" />
      </div>
      <div className="truncate text-xl font-semibold text-ink">
        {kind === 'money' ? <Money value={value} {...(currency ? { currency } : {})} tone={tone} /> : kind === 'percent' ? <Pct value={value} tone={tone} decimals={2} /> : <span>{value ?? '—'}</span>}
      </div>
      {delta !== undefined ? (
        <div className="text-xs text-muted">
          <Money value={delta} {...(currency ? { currency } : {})} tone="pnl" /> {deltaLabel}
        </div>
      ) : null}
      {footer ? <div className="text-xs text-muted">{footer}</div> : null}
    </div>
  );
}
