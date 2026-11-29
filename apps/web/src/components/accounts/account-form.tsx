'use client';
import { Pencil, Plus } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { saveAccountAction } from '@/app/(app)/accounts/actions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/field';
import { ACCOUNT_TYPE_LABEL, DEFAULTS_BY_TYPE, REPORTING_CLASS_LABEL, VALUATION_MODE_LABEL } from './labels';

export interface AccountFormValues {
  name: string;
  type: string;
  currency: string;
  institutionName: string;
  reportingClass: string;
  valuationMode: string;
  costMethod: string;
  includeInNetWorth: boolean;
  isTrading: boolean;
  hasCredit: boolean;
  purpose: string;
  notes: string;
  openingAmount: string;
  openingAt: string;
}

const EMPTY: AccountFormValues = {
  name: '',
  type: 'BANK',
  currency: 'EUR',
  institutionName: '',
  reportingClass: 'LIQUIDITY',
  valuationMode: 'LEDGER',
  costMethod: 'AVERAGE_COST',
  includeInNetWorth: true,
  isTrading: false,
  hasCredit: false,
  purpose: '',
  notes: '',
  openingAmount: '',
  openingAt: '',
};

export function AccountDialog({ edit, institutions }: { edit?: { id: string; values: Partial<AccountFormValues> }; institutions: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant={edit ? 'secondary' : 'primary'} size={edit ? 'sm' : 'md'} onClick={() => setOpen(true)}>
        {edit ? <Pencil /> : <Plus />} {edit ? 'Edit' : 'New account'}
      </Button>
      <DialogContent title={edit ? 'Edit account' : 'New account'} description={edit ? undefined : 'Any bank, savings, investment or trading account — create as many as you need.'} wide>
        {open ? <AccountForm edit={edit} institutions={institutions} onDone={() => setOpen(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AccountForm({ edit, institutions, onDone }: { edit?: { id: string; values: Partial<AccountFormValues> }; institutions: string[]; onDone: () => void }) {
  const [f, setF] = useState<AccountFormValues>({ ...EMPTY, ...(edit?.values ?? {}) });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (patch: Partial<AccountFormValues>) => setF((x) => ({ ...x, ...patch }));

  function onType(type: string) {
    const d = DEFAULTS_BY_TYPE[type]!;
    const trading = type === 'CFD_BROKER';
    set({ type, reportingClass: d.reportingClass, valuationMode: d.valuationMode, isTrading: trading, hasCredit: trading });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    setFormError(null);
    start(async () => {
      const input = {
        name: f.name,
        type: f.type,
        currency: f.currency,
        institutionName: f.institutionName || undefined,
        reportingClass: f.reportingClass,
        valuationMode: f.valuationMode,
        costMethod: f.costMethod,
        includeInNetWorth: f.includeInNetWorth,
        isTrading: f.isTrading,
        hasCredit: f.hasCredit,
        purpose: f.purpose,
        notes: f.notes,
        ...(edit ? {} : { opening: f.openingAmount.trim() ? { amount: f.openingAmount, at: f.openingAt || new Date().toISOString().slice(0, 10) } : null }),
      };
      const res = await saveAccountAction({ ...(edit ? { id: edit.id } : {}), input: input as never });
      if (!res.ok) {
        setErrors(res.fields ?? {});
        setFormError(res.error ?? 'Not saved');
        return;
      }
      toast.success(res.message ?? 'Saved');
      onDone();
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="name" error={errors.name ?? null}>
          <Input id="name" value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Boursorama, Livret A, IC Markets – day trading" required autoFocus />
        </Field>
        <Field label="Institution / broker" htmlFor="institutionName" hint="Several accounts can share one institution.">
          <Input id="institutionName" list="institutions" value={f.institutionName} onChange={(e) => set({ institutionName: e.target.value })} />
          <datalist id="institutions">
            {institutions.map((i) => (
              <option key={i} value={i} />
            ))}
          </datalist>
        </Field>
        <Field label="Type" htmlFor="type">
          <Select id="type" value={f.type} onChange={(e) => onType(e.target.value)} disabled={!!edit}>
            {Object.entries(ACCOUNT_TYPE_LABEL).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Currency" htmlFor="currency" error={errors.currency ?? null} hint={edit ? 'Locked once the account has transactions.' : 'ISO code, e.g. EUR, USD.'}>
          <Input id="currency" value={f.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} maxLength={10} required />
        </Field>
        <Field label="Reported under" htmlFor="reportingClass" hint="Keeps savings, long-term investing and trading separate everywhere.">
          <Select id="reportingClass" value={f.reportingClass} onChange={(e) => set({ reportingClass: e.target.value })}>
            {Object.entries(REPORTING_CLASS_LABEL).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Purpose (optional)" htmlFor="purpose">
          <Input id="purpose" value={f.purpose} onChange={(e) => set({ purpose: e.target.value })} placeholder="e.g. Day trading, Experimental, Long term" />
        </Field>
        {!edit ? (
          <>
            <Field label="Starting balance (optional)" htmlFor="openingAmount" error={errors['opening.amount'] ?? null} hint="Booked as an opening balance — never as income.">
              <Input id="openingAmount" inputMode="decimal" value={f.openingAmount} onChange={(e) => set({ openingAmount: e.target.value })} placeholder="0,00" />
            </Field>
            <Field label="…as of" htmlFor="openingAt" hint="The date tracking starts for this account.">
              <Input id="openingAt" type="date" value={f.openingAt} onChange={(e) => set({ openingAt: e.target.value })} />
            </Field>
          </>
        ) : null}
      </div>

      <details className="text-sm">
        <summary className="cursor-pointer text-xs text-muted">Advanced</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field label="Valuation" htmlFor="valuationMode">
            <Select id="valuationMode" value={f.valuationMode} onChange={(e) => set({ valuationMode: e.target.value })}>
              {Object.entries(VALUATION_MODE_LABEL).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Cost basis method" htmlFor="costMethod" hint="PMP (weighted average) is the French rule for securities.">
            <Select id="costMethod" value={f.costMethod} onChange={(e) => set({ costMethod: e.target.value })}>
              <option value="AVERAGE_COST">Weighted average (PMP)</option>
              <option value="FIFO">FIFO</option>
            </Select>
          </Field>
          <div className="flex flex-col gap-2 sm:col-span-2">
            <Checkbox label="Include in net worth" checked={f.includeInNetWorth} onChange={(e) => set({ includeInNetWorth: e.target.checked })} />
            <Checkbox label="Trading account (trades, open positions, capital evolution)" checked={f.isTrading} onChange={(e) => set({ isTrading: e.target.checked })} />
            <Checkbox label="Broker can credit bonuses (tracked separately from your money)" checked={f.hasCredit} onChange={(e) => set({ hasCredit: e.target.checked })} />
          </div>
          <Field label="Notes" htmlFor="notes" className="sm:col-span-2">
            <Textarea id="notes" value={f.notes} onChange={(e) => set({ notes: e.target.value })} />
          </Field>
        </div>
      </details>

      {formError ? <p className="rounded-lg bg-negative-soft px-3 py-2 text-sm text-negative" role="alert">{formError}</p> : null}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : edit ? 'Save' : 'Create account'}
        </Button>
      </div>
    </form>
  );
}
