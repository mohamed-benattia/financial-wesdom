'use client';
import { Undo2 } from 'lucide-react';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { rollbackImportAction } from '@/app/(app)/import/actions';
import { useFormat } from '@/components/format-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/format';

export function ImportHistory({ batches }: { batches: Array<{ id: string; kind: string; filename: string; status: string; createdAt: string; summary: unknown }> }) {
  const { locale, timeZone } = useFormat();
  const [pending, start] = useTransition();
  if (batches.length === 0) return <p className="text-sm text-muted">No import yet.</p>;
  return (
    <ul className="divide-y divide-line">
      {batches.map((b) => {
        const summary = b.summary as { counts?: Record<string, number>; created?: number; duplicates?: number; errors?: number } | null;
        const isBroker = b.kind === 'BROKER_TRADES_CSV' || b.kind === 'BROKER_HOLDINGS_CSV';
        const brokerLabel = b.kind === 'BROKER_HOLDINGS_CSV' ? 'buys & sells' : 'trades';
        const counts = isBroker && summary ? { [brokerLabel]: summary.created ?? 0, 'already recorded': summary.duplicates ?? 0, errors: summary.errors ?? 0 } : summary?.counts;
        return (
          <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span>
              <span className="text-ink">{b.filename}</span> <Badge>{isBroker ? brokerLabel : 'workbook'}</Badge> <span className="text-xs text-muted">{formatDate(b.createdAt, { locale, timeZone, withTime: true })}</span>
              {counts ? <span className="ml-2 text-xs text-muted">{Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(' · ')}</span> : null}
            </span>
            <span className="flex items-center gap-2">
              <Badge tone={b.status === 'COMMITTED' ? 'positive' : 'neutral'}>{b.status.toLowerCase().replace('_', ' ')}</Badge>
              {b.status === 'COMMITTED' ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      if (!window.confirm(isBroker ? `Delete the ${brokerLabel} created by this import? Their ledger entries are voided (kept in history).` : 'Remove the plan lines and monthly figures created by this import?')) return;
                      const r = await rollbackImportAction(b.id);
                      if (r.ok) toast.success(r.message ?? 'Rolled back');
                      else toast.error(r.error ?? 'Failed');
                    })
                  }
                >
                  <Undo2 /> Roll back
                </Button>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
