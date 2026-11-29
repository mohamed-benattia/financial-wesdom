'use client';
import { Table2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';

/** Chart container with the accessibility twin: every chart can be read as a table. */
export function ChartFrame({ title, description, legend, table, children }: { title: string; description?: ReactNode; legend?: Array<{ label: string; color: string; dashed?: boolean }>; table: ReactNode; children: ReactNode }) {
  const [showTable, setShowTable] = useState(false);
  return (
    <figure className="rounded-xl border border-line bg-surface px-5 py-4">
      <figcaption className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-ink">{title}</p>
          {description ? <p className="mt-0.5 text-xs text-muted">{description}</p> : null}
        </div>
        <div className="flex items-center gap-3">
          {legend?.map((l) => (
            <span key={l.label} className="inline-flex items-center gap-1.5 text-xs text-ink-2">
              <svg width="16" height="8" aria-hidden="true">
                <line x1="0" y1="4" x2="16" y2="4" stroke={l.color} strokeWidth="2" strokeDasharray={l.dashed ? '3 3' : undefined} strokeLinecap="round" />
              </svg>
              {l.label}
            </span>
          ))}
          <button type="button" onClick={() => setShowTable((x) => !x)} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted hover:bg-surface-2 hover:text-ink" aria-pressed={showTable}>
            <Table2 className="size-3.5" /> {showTable ? 'Chart' : 'Table'}
          </button>
        </div>
      </figcaption>
      {showTable ? <div className="max-h-80 overflow-auto">{table}</div> : children}
    </figure>
  );
}

export const AXIS = { stroke: 'var(--axis)', tick: { fill: 'var(--muted)', fontSize: 11 }, tickLine: false } as const;

/**
 * Time-axis domain with padding when all points are (nearly) simultaneous: a degenerate
 * domain makes the chart generate identical ticks (duplicate keys, unreadable axis).
 */
export function timeDomain(times: number[]): [number, number] {
  if (times.length === 0) return [0, 1];
  const min = Math.min(...times);
  const max = Math.max(...times);
  const pad = max - min < 86_400_000 ? 43_200_000 : 0;
  return [min - pad, max + pad];
}

/** Evenly spaced, distinct ticks across a time domain (rounded to the hour or day). */
export function timeTicks([min, max]: [number, number], count = 5): number[] {
  const span = max - min;
  if (span <= 0) return [min];
  const unit = span > 3 * 86_400_000 ? 86_400_000 : 3_600_000;
  const out = new Set<number>();
  for (let i = 0; i < count; i++) out.add(Math.round((min + (span * i) / (count - 1)) / unit) * unit);
  return [...out].filter((t) => t >= min && t <= max).sort((a, b) => a - b);
}
