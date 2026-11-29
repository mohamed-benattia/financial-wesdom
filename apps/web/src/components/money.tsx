'use client';
import { formatMoney, formatNumber, formatPercent, signOf } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useFormat } from './format-context';

type Value = string | null | undefined;

/**
 * Money display. `tone="pnl"` colours by sign (gain/loss) and always shows the sign,
 * so the information never relies on colour alone.
 */
export function Money({ value, currency, tone = 'plain', compact, className }: { value: Value; currency?: string; tone?: 'plain' | 'pnl' | 'muted'; compact?: boolean; className?: string }) {
  const { locale, baseCurrency } = useFormat();
  const s = signOf(value);
  const text = formatMoney(value, { locale, currency: currency ?? baseCurrency, signed: tone === 'pnl', ...(compact ? { compact } : {}) });
  return (
    <span
      className={cn(
        'whitespace-nowrap',
        tone === 'pnl' && s > 0 && 'text-positive',
        tone === 'pnl' && s < 0 && 'text-negative',
        tone === 'muted' && 'text-muted',
        (value === null || value === undefined) && 'text-muted',
        className,
      )}
      title={value ?? 'Not available'}
    >
      {text}
    </span>
  );
}

export function Pct({ value, signed, tone = 'plain', decimals = 1, className }: { value: Value; signed?: boolean; tone?: 'plain' | 'pnl'; decimals?: number; className?: string }) {
  const { locale } = useFormat();
  const s = signOf(value);
  return (
    <span className={cn('whitespace-nowrap', tone === 'pnl' && s > 0 && 'text-positive', tone === 'pnl' && s < 0 && 'text-negative', value == null && 'text-muted', className)}>
      {formatPercent(value, { locale, decimals, signed: signed ?? tone === 'pnl' })}
    </span>
  );
}

export function Num({ value, decimals, maxDecimals, className }: { value: Value; decimals?: number; maxDecimals?: number; className?: string }) {
  const { locale } = useFormat();
  return <span className={cn('whitespace-nowrap', className)}>{formatNumber(value, { locale, ...(decimals !== undefined ? { decimals } : {}), ...(maxDecimals !== undefined ? { maxDecimals } : {}) })}</span>;
}
