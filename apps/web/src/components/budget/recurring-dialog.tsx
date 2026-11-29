'use client';
import { Repeat } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { createRecurringAction } from '@/app/(app)/budget/actions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';

export function RecurringDialog({ accounts, categories }: { accounts: Array<{ id: string; name: string }>; categories: Array<{ id: string; name: string; nature: string; parentId: string | null }> }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<Record<string, string>>({ kind: 'EXPENSE', frequency: 'MONTHLY', interval: '1', dayOfMonth: '5', startDate: new Date().toISOString().slice(0, 10) });
  const [pending, start] = useTransition();
  const set = (k: string, value: string) => setV((x) => ({ ...x, [k]: value }));
  const natures = v.kind === 'INCOME' ? ['INCOME', 'EMPLOYER_CONTRIBUTION'] : ['EXPENSE', 'TAX'];
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button onClick={() => setOpen(true)}>
        <Repeat /> Recurring item
      </Button>
      <DialogContent title="Recurring item" description="Appears in the monthly forecast; it only becomes a real transaction when you confirm it.">
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await createRecurringAction({
                name: v.name,
                kind: v.kind,
                amount: v.amount,
                accountId: v.accountId,
                categoryId: v.kind === 'TRANSFER' ? null : v.categoryId,
                toAccountId: v.kind === 'TRANSFER' ? v.toAccountId : null,
                frequency: v.frequency,
                interval: Number(v.interval || 1),
                dayOfMonth: v.frequency === 'WEEKLY' ? null : Number(v.dayOfMonth || 1),
                weekday: v.frequency === 'WEEKLY' ? Number(v.weekday || 1) : null,
                startDate: v.startDate,
              });
              if (r.ok) {
                toast.success(r.message ?? 'Saved');
                setOpen(false);
              } else toast.error(r.error ?? 'Not saved');
            });
          }}
        >
          <Field label="Name" htmlFor="rc-name" className="sm:col-span-2">
            <Input id="rc-name" value={v.name ?? ''} onChange={(e) => set('name', e.target.value)} placeholder="Loyer, Internet, Football Pantin…" required />
          </Field>
          <Field label="Type" htmlFor="rc-kind">
            <Select id="rc-kind" value={v.kind} onChange={(e) => set('kind', e.target.value)}>
              <option value="EXPENSE">Expense</option>
              <option value="INCOME">Income</option>
              <option value="TRANSFER">Transfer (e.g. monthly Livret A saving)</option>
            </Select>
          </Field>
          <Field label="Amount" htmlFor="rc-amount">
            <Input id="rc-amount" inputMode="decimal" value={v.amount ?? ''} onChange={(e) => set('amount', e.target.value)} required />
          </Field>
          <Field label={v.kind === 'TRANSFER' ? 'From account' : 'Account'} htmlFor="rc-account">
            <Select id="rc-account" value={v.accountId ?? ''} onChange={(e) => set('accountId', e.target.value)} required>
              <option value="" disabled>
                Choose…
              </option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
          {v.kind === 'TRANSFER' ? (
            <Field label="To account" htmlFor="rc-to">
              <Select id="rc-to" value={v.toAccountId ?? ''} onChange={(e) => set('toAccountId', e.target.value)} required>
                <option value="" disabled>
                  Choose…
                </option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Category" htmlFor="rc-cat">
              <Select id="rc-cat" value={v.categoryId ?? ''} onChange={(e) => set('categoryId', e.target.value)} required>
                <option value="" disabled>
                  Choose…
                </option>
                {categories.filter((c) => natures.includes(c.nature)).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.parentId ? '↳ ' : ''}
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Frequency" htmlFor="rc-freq">
            <Select id="rc-freq" value={v.frequency} onChange={(e) => set('frequency', e.target.value)}>
              <option value="MONTHLY">Monthly</option>
              <option value="WEEKLY">Weekly</option>
              <option value="YEARLY">Yearly</option>
            </Select>
          </Field>
          {v.frequency === 'WEEKLY' ? (
            <Field label="Weekday (1 = Monday)" htmlFor="rc-wd">
              <Input id="rc-wd" type="number" min={1} max={7} value={v.weekday ?? '1'} onChange={(e) => set('weekday', e.target.value)} />
            </Field>
          ) : (
            <Field label="Day of month" htmlFor="rc-dom" hint="31 = last day of shorter months">
              <Input id="rc-dom" type="number" min={1} max={31} value={v.dayOfMonth} onChange={(e) => set('dayOfMonth', e.target.value)} />
            </Field>
          )}
          <Field label="Starting" htmlFor="rc-start">
            <Input id="rc-start" type="date" value={v.startDate} onChange={(e) => set('startDate', e.target.value)} />
          </Field>
          <div className="flex justify-end sm:col-span-2">
            <Button type="submit" variant="primary" disabled={pending}>
              Add
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
