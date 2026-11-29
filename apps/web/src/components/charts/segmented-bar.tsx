'use client';
import { useFormat } from '@/components/format-context';
import { Table, Td, Th } from '@/components/ui/table';
import { formatMoney, formatPercent } from '@/lib/format';
import { ChartFrame } from './chart-frame';

const SLOTS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)'];
/** Slots whose fill needs dark text (yellow) — see the data-viz palette. */
const DARK_TEXT = new Set([3]);

export interface Part {
  key: string;
  label: string;
  value: string;
  share: string | null;
}

/**
 * Tall segmented bar: one whole split into ≤ 6 parts (the tail folds into "Other").
 * Colour follows the part's fixed order (never its rank in a filtered view).
 */
export function SegmentedBar({ title, description, parts, currency }: { title: string; description?: string; parts: Part[]; currency: string }) {
  const { locale } = useFormat();
  const positive = parts.filter((p) => Number(p.share ?? 0) > 0);
  const shown = positive.length > 6 ? [...positive.slice(0, 5), foldOther(positive.slice(5))] : positive;
  if (shown.length === 0) return null;
  return (
    <ChartFrame
      title={title}
      {...(description ? { description } : {})}
      table={
        <Table>
          <thead>
            <tr>
              <Th>Part</Th>
              <Th numeric>Value</Th>
              <Th numeric>Share</Th>
            </tr>
          </thead>
          <tbody>
            {parts.map((p) => (
              <tr key={p.key}>
                <Td>{p.label}</Td>
                <Td numeric>{formatMoney(p.value, { locale, currency })}</Td>
                <Td numeric>{formatPercent(p.share, { locale, decimals: 1 })}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      }
    >
      <div className="flex h-7 w-full gap-[2px] overflow-hidden" role="img" aria-label={shown.map((p) => `${p.label} ${formatPercent(p.share, { locale, decimals: 0 })}`).join(', ')}>
        {shown.map((p, i) => {
          const pct = Number(p.share ?? 0) * 100;
          return (
            <div
              key={p.key}
              className="flex h-full items-center rounded-[4px] px-2 text-[11px] font-semibold"
              style={{ width: `${pct}%`, background: SLOTS[i], color: DARK_TEXT.has(i) ? '#0b0b0b' : '#ffffff' }}
              title={`${p.label}: ${formatMoney(p.value, { locale, currency })} (${formatPercent(p.share, { locale, decimals: 1 })})`}
            >
              {pct >= 9 ? formatPercent(p.share, { locale, decimals: 0 }) : null}
            </div>
          );
        })}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
        {shown.map((p, i) => (
          <li key={p.key} className="inline-flex items-center gap-1.5 text-xs text-ink-2">
            <span className="size-2.5 rounded-sm" style={{ background: SLOTS[i] }} />
            {p.label}
            {Number(p.share ?? 0) * 100 < 9 ? <span className="text-muted">{formatPercent(p.share, { locale, decimals: 1 })}</span> : null}
          </li>
        ))}
      </ul>
    </ChartFrame>
  );
}

function foldOther(rest: Part[]): Part {
  const value = rest.reduce((a, p) => a + Number(p.value), 0);
  const share = rest.reduce((a, p) => a + Number(p.share ?? 0), 0);
  return { key: 'other', label: 'Other', value: String(value), share: String(share) };
}
