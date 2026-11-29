'use client';
import { Lock, RotateCcw, Trash2 } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { deleteTransactionAction, restoreTransactionAction } from '@/app/(app)/transactions/actions';
import { TX_TYPE_LABEL } from '@/components/accounts/labels';
import { useFormat } from '@/components/format-context';
import { Money } from '@/components/money';
import { type OperationDraft, OperationForm, toLocalInput } from '@/components/operations/operation-form';
import { EmptyState } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { formatDate } from '@/lib/format';
import type { EntryOptions } from '@/server/queries/options';
import type { TxRowDTO } from '@/server/queries/transactions';

export type TxRow = TxRowDTO & { runningBalance?: string | null };

export function TransactionTable({ rows, options, showBalance, emptyText = 'No transactions yet.' }: { rows: TxRow[]; options: EntryOptions; showBalance?: boolean; emptyText?: string }) {
  const { locale, timeZone } = useFormat();
  const [editing, setEditing] = useState<TxRow | null>(null);
  const [pending, start] = useTransition();

  if (rows.length === 0) return <EmptyState title={emptyText}>Use the “New” button (or press N) to record one.</EmptyState>;

  const remove = (id: string) =>
    start(async () => {
      const r = await deleteTransactionAction(id);
      if (r.ok) toast.success(r.message ?? 'Deleted', { action: { label: 'Undo', onClick: () => void restoreTransactionAction(id) } });
      else toast.error(r.error ?? 'Not deleted');
    });
  const restore = (id: string) =>
    start(async () => {
      const r = await restoreTransactionAction(id);
      if (r.ok) toast.success(r.message ?? 'Restored');
      else toast.error(r.error ?? 'Not restored');
    });

  return (
    <>
      <Table>
        <thead>
          <tr>
            <Th>Date</Th>
            <Th>Description</Th>
            <Th className="hidden md:table-cell">Account</Th>
            <Th className="hidden lg:table-cell">Category</Th>
            <Th numeric>Amount</Th>
            {showBalance ? <Th numeric className="hidden sm:table-cell">Balance</Th> : null}
            <Th className="w-10" aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Tr key={r.id} className={r.deleted ? 'opacity-60' : r.operation ? 'cursor-pointer' : ''} onClick={() => (r.operation && !r.deleted ? setEditing(r) : undefined)}>
              <Td className="tabular whitespace-nowrap text-ink-2">{formatDate(r.occurredAt, { locale, timeZone })}</Td>
              <Td>
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-ink">{r.description || r.payee || TX_TYPE_LABEL[r.type] || r.type}</span>
                  <span className="flex flex-wrap items-center gap-1 text-[11px] text-muted">
                    <Badge>{TX_TYPE_LABEL[r.type] ?? r.type}</Badge>
                    {r.status === 'PENDING' ? <Badge tone="warning">Pending</Badge> : null}
                    {r.source !== 'MANUAL' ? <Badge tone="accent">{r.source.toLowerCase()}</Badge> : null}
                    {r.generated ? (
                      <Badge>
                        <Lock /> from trade
                      </Badge>
                    ) : null}
                    <span className="md:hidden">{r.accountLabel}</span>
                  </span>
                </div>
              </Td>
              <Td className="hidden text-ink-2 md:table-cell">{r.accountLabel}</Td>
              <Td className="hidden text-ink-2 lg:table-cell">{r.categoryLabel ?? '—'}</Td>
              <Td numeric>
                {r.amount !== null ? (
                  <span className="inline-flex items-center gap-1.5">
                    {r.isCredit ? <Badge tone="warning">bonus</Badge> : null}
                    <Money value={r.amount} currency={r.currency ?? undefined} tone={r.tone === 'pnl' ? 'pnl' : 'plain'} />
                  </span>
                ) : (
                  '—'
                )}
              </Td>
              {showBalance ? (
                <Td numeric className="hidden text-ink-2 sm:table-cell">
                  {r.runningBalance != null ? <Money value={r.runningBalance} currency={r.currency ?? undefined} /> : '—'}
                </Td>
              ) : null}
              <Td onClick={(e) => e.stopPropagation()}>
                {r.deleted ? (
                  <Button variant="ghost" size="icon" aria-label="Restore" disabled={pending} onClick={() => restore(r.id)}>
                    <RotateCcw />
                  </Button>
                ) : !r.generated ? (
                  <Button variant="ghost" size="icon" aria-label="Delete" disabled={pending} onClick={() => remove(r.id)}>
                    <Trash2 />
                  </Button>
                ) : null}
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        {editing?.operation ? (
          <DialogContent title="Edit entry" description="Changes are versioned and kept in the audit trail.">
            <OperationForm
              key={editing.id}
              options={options}
              editId={editing.id}
              version={editing.version}
              allowKindChange={false}
              initial={{ ...(editing.operation as unknown as OperationDraft), occurredAt: toLocalInput(String(editing.operation.occurredAt), timeZone) }}
              onDone={() => setEditing(null)}
            />
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
