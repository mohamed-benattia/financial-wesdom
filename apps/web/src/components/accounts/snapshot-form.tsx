'use client';
import { ClipboardCheck } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { saveSnapshotAction } from '@/app/(app)/accounts/actions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/field';
import { useFormat } from '../format-context';
import { toLocalInput } from '../operations/operation-form';

/**
 * Record what the bank/broker reports right now. Used to value statement-based plans
 * (PEG/PERCOL), floating P&L of open trades, and to reconcile ledger vs statement.
 */
export function SnapshotDialog({ accountId, currency, kind }: { accountId: string; currency: string; kind: 'TRADING' | 'STATEMENT' | 'BANK' }) {
  const { timeZone } = useFormat();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (k: string, value: string) => setV((x) => ({ ...x, [k]: value }));
  const field = (k: string, label: string, hint?: string) => (
    <Field label={`${label} (${currency})`} htmlFor={k} error={errors[k] ?? null} {...(hint ? { hint } : {})}>
      <Input id={k} inputMode="decimal" value={v[k] ?? ''} onChange={(e) => set(k, e.target.value)} />
    </Field>
  );

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    setFormError(null);
    start(async () => {
      const res = await saveSnapshotAction({ accountId, ...v, at: v.at || toLocalInput(new Date().toISOString(), timeZone) });
      if (!res.ok) {
        setErrors(res.fields ?? {});
        setFormError(res.error ?? 'Not saved');
        return;
      }
      toast.success(res.message ?? 'Saved');
      setOpen(false);
      setV({});
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button size="sm" onClick={() => setOpen(true)}>
        <ClipboardCheck /> Record statement
      </Button>
      <DialogContent title="Record what the statement says" description="Leave blank what you don't know — missing figures are never assumed.">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field label="As of" htmlFor="at">
            <Input id="at" type="datetime-local" value={v.at ?? toLocalInput(new Date().toISOString(), timeZone)} onChange={(e) => set('at', e.target.value)} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            {kind === 'TRADING' ? (
              <>
                {field('balance', 'Balance', 'Your money incl. closed P&L, excl. bonus')}
                {field('equity', 'Equity', 'Balance + credit + floating P&L')}
                {field('credit', 'Credit / bonus')}
                {field('unrealized', 'Floating P&L')}
                {field('withdrawable', 'Withdrawable')}
                {field('freeMargin', 'Free margin')}
              </>
            ) : kind === 'STATEMENT' ? (
              <>
                {field('marketValue', 'Total value on the statement')}
                {field('balance', 'Cash part (optional)')}
              </>
            ) : (
              field('balance', 'Balance on the statement')
            )}
          </div>
          <Field label="Notes" htmlFor="snap-notes">
            <Textarea id="snap-notes" value={v.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
          </Field>
          {formError ? <p className="rounded-lg bg-negative-soft px-3 py-2 text-sm text-negative" role="alert">{formError}</p> : null}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
