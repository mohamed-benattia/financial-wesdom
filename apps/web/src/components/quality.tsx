'use client';
import { AlertTriangle, CircleDashed, Clock, HelpCircle } from 'lucide-react';
import { Tip } from './ui/tooltip';
import { cn } from '@/lib/utils';

export interface QualityDTO {
  status: 'OK' | 'ESTIMATED' | 'STALE' | 'MISSING';
  issues: Array<{ code: string; status: string; message: string }>;
}

const META = {
  ESTIMATED: { label: 'Estimated', icon: CircleDashed, cls: 'text-warning bg-warning-soft' },
  STALE: { label: 'Stale', icon: Clock, cls: 'text-warning bg-warning-soft' },
  MISSING: { label: 'Missing data', icon: AlertTriangle, cls: 'text-negative bg-negative-soft' },
} as const;

/**
 * Makes data quality visible: nothing approximate or missing is ever shown as if it were
 * exact. Hover/focus lists every reason.
 */
export function QualityBadge({ quality, compact, className }: { quality: QualityDTO | null | undefined; compact?: boolean; className?: string }) {
  if (!quality || quality.status === 'OK') {
    const infos = quality?.issues ?? [];
    if (infos.length === 0) return null;
    return (
      <Tip content={<IssueList quality={quality!} />}>
        <button type="button" className={cn('inline-flex text-muted', className)} aria-label="Notes about this figure">
          <HelpCircle className="size-3.5" />
        </button>
      </Tip>
    );
  }
  const m = META[quality.status];
  const Icon = m.icon;
  return (
    <Tip content={<IssueList quality={quality} />}>
      <button type="button" className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium', m.cls, className)} aria-label={`${m.label}: ${quality.issues.map((i) => i.message).join('; ')}`}>
        <Icon className="size-3" />
        {compact ? null : m.label}
      </button>
    </Tip>
  );
}

function IssueList({ quality }: { quality: QualityDTO }) {
  return (
    <ul className="space-y-1">
      {quality.issues.slice(0, 8).map((i) => (
        <li key={`${i.code}-${i.message}`}>• {i.message}</li>
      ))}
      {quality.issues.length > 8 ? <li>… and {quality.issues.length - 8} more</li> : null}
    </ul>
  );
}
