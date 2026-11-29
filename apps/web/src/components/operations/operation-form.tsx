'use client';
import { useEffect, useMemo, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { saveOperationAction } from '@/app/(app)/transactions/actions';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import type { EntryOptions } from '@/server/queries/options';
import { useFormat } from '../format-context';
import { CATEGORY_NATURES, KIND_GROUPS, type Kind } from './kinds';

export interface OperationDraft {
  kind: Kind;
  accountId?: string;
  fromAccountId?: string;
  toAccountId?: string;
  categoryId?: string;
  amount?: string;
  toAmount?: string;
  baseAmount?: string;
  withholdingTax?: string;
  balance?: 'CASH' | 'CREDIT';
  adjustmentClass?: 'PERFORMANCE' | 'EXTERNAL' | 'THIRD_PARTY' | 'UNEXPLAINED';
  occurredAt?: string;
  description?: string;
  payee?: string;
  notes?: string;
}

const LAST_ACCOUNT_KEY = 'fcc:last-account';

function nowLocal(timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/** ISO instant → wall clock in the user's time zone, for datetime-local inputs. */
export function toLocalInput(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

function categoryLabel(c: EntryOptions['categories'][number], all: EntryOptions['categories']): string {
  const parent = c.parentId ? all.find((p) => p.id === c.parentId) : undefined;
  return parent ? `${parent.name} › ${c.name}` : c.name;
}

export function OperationForm({
  options,
  initial,
  editId,
  version,
  onDone,
  allowKindChange = true,
}: {
  options: EntryOptions;
  initial?: OperationDraft;
  editId?: string;
  version?: number;
  onDone?: () => void;
  allowKindChange?: boolean;
}) {
  const { timeZone } = useFormat();
  const [draft, setDraft] = useState<OperationDraft>(() => initial ?? { kind: 'EXPENSE' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (patch: Partial<OperationDraft>) => setDraft((d) => ({ ...d, ...patch }));

  useEffect(() => {
    // Defaults on the client only (time zone & remembered account).
    setDraft((d) => {
      const last = typeof window !== 'undefined' ? window.localStorage.getItem(LAST_ACCOUNT_KEY) : null;
      const fallback = last && options.accounts.some((a) => a.id === last) ? last : options.accounts[0]?.id;
      return {
        ...d,
        occurredAt: d.occurredAt ?? nowLocal(timeZone),
        accountId: d.accountId ?? fallback,
        fromAccountId: d.fromAccountId ?? fallback,
      };
    });
  }, [options.accounts, timeZone]);

  const kind = draft.kind;
  const tradingOnly = ['BONUS_CREDIT', 'BONUS_REMOVAL', 'BONUS_CONVERSION', 'COMMISSION', 'SWAP'].includes(kind);
  const accountChoices = tradingOnly ? options.accounts.filter((a) => a.isTrading || a.hasCredit) : options.accounts;
  const categoryChoices = useMemo(() => {
    const natures = CATEGORY_NATURES[kind];
    if (!natures) return [];
    return options.categories.filter((c) => natures.includes(c.nature) && !c.systemKey);
  }, [kind, options.categories]);
  const fromAcc = options.accounts.find((a) => a.id === draft.fromAccountId);
  const toAcc = options.accounts.find((a) => a.id === draft.toAccountId);
  const acc = options.accounts.find((a) => a.id === draft.accountId);
  const crossCurrency = kind === 'TRANSFER' && fromAcc && toAcc && fromAcc.currency !== toAcc.currency;
  const help = KIND_GROUPS.flatMap((g) => g.kinds).find((k) => k.kind === kind)?.help;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    setFormError(null);
    const common = { occurredAt: draft.occurredAt, description: draft.description ?? '', payee: draft.payee ?? '', notes: draft.notes ?? '' };
    let operation: Record<string, unknown>;
    switch (kind) {
      case 'TRANSFER':
        operation = { kind, fromAccountId: draft.fromAccountId, toAccountId: draft.toAccountId, amount: draft.amount, ...(crossCurrency ? { toAmount: draft.toAmount } : {}), ...(draft.baseAmount ? { baseAmount: draft.baseAmount } : {}), ...common };
        break;
      case 'EXPENSE':
      case 'INCOME':
      case 'REFUND':
        operation = { kind, accountId: draft.accountId, categoryId: draft.categoryId, amount: draft.amount, ...common };
        break;
      case 'DIVIDEND':
        operation = { kind, accountId: draft.accountId, amount: draft.amount, ...(draft.withholdingTax ? { withholdingTax: draft.withholdingTax } : {}), ...common };
        break;
      case 'ADJUSTMENT':
        operation = { kind, accountId: draft.accountId, amount: draft.amount, balance: draft.balance ?? 'CASH', adjustmentClass: draft.adjustmentClass, ...common };
        break;
      default:
        operation = { kind, accountId: draft.accountId, amount: draft.amount, ...common };
    }
    start(async () => {
      const res = await saveOperationAction({ ...(editId ? { id: editId } : {}), ...(version !== undefined ? { version } : {}), operation: operation as never });
      if (!res.ok) {
        setErrors(res.fields ?? {});
        setFormError(res.error ?? 'Not saved');
        return;
      }
      const used = (operation.accountId ?? operation.fromAccountId) as string | undefined;
      if (used) window.localStorage.setItem(LAST_ACCOUNT_KEY, used);
      toast.success(res.message ?? 'Saved');
      onDone?.();
    });
  }

  const accountSelect = (key: 'accountId' | 'fromAccountId' | 'toAccountId', label: string, list = accountChoices) => (
    <Field label={label} htmlFor={key} error={errors[key] ?? null}>
      <Select id={key} value={draft[key] ?? ''} onChange={(e) => set({ [key]: e.target.value })} required>
        <option value="" disabled>
          Choose an account
        </option>
        {list.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} ({a.currency})
          </option>
        ))}
      </Select>
    </Field>
  );

  if (options.accounts.length === 0) {
    return <p className="text-sm text-ink-2">Create an account first (Accounts → New account).</p>;
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {allowKindChange ? (
        <Field label="What happened?" htmlFor="kind" hint={help}>
          <Select id="kind" value={kind} onChange={(e) => set({ kind: e.target.value as Kind, categoryId: undefined })}>
            {KIND_GROUPS.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.kinds.map((k) => (
                  <option key={k.kind} value={k.kind}>
                    {k.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </Field>
      ) : (
        <p className="text-xs text-muted">{help}</p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {kind === 'TRANSFER' ? (
          <>
            {accountSelect('fromAccountId', 'From', options.accounts)}
            {accountSelect('toAccountId', 'To', options.accounts.filter((a) => a.id !== draft.fromAccountId))}
          </>
        ) : (
          accountSelect('accountId', tradingOnly ? 'Trading account' : 'Account')
        )}

        {categoryChoices.length > 0 ? (
          <Field label="Category" htmlFor="categoryId" error={errors.categoryId ?? null}>
            <Select id="categoryId" value={draft.categoryId ?? ''} onChange={(e) => set({ categoryId: e.target.value })} required>
              <option value="" disabled>
                Choose a category
              </option>
              {categoryChoices.map((c) => (
                <option key={c.id} value={c.id}>
                  {categoryLabel(c, options.categories)}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        <Field
          label={kind === 'COMMISSION' || kind === 'SWAP' || kind === 'ADJUSTMENT' ? `Amount (signed${acc ? `, ${acc.currency}` : ''})` : `Amount${kind === 'TRANSFER' && fromAcc ? ` (${fromAcc.currency})` : acc ? ` (${acc.currency})` : ''}`}
          htmlFor="amount"
          error={errors.amount ?? null}
          hint={kind === 'ADJUSTMENT' ? 'Positive adds to the balance, negative removes.' : undefined}
        >
          <Input id="amount" inputMode="decimal" autoComplete="off" placeholder="0,00" value={draft.amount ?? ''} onChange={(e) => set({ amount: e.target.value })} required />
        </Field>

        {crossCurrency ? (
          <Field label={`Amount received (${toAcc!.currency})`} htmlFor="toAmount" error={errors.toAmount ?? null} hint="The executed exchange rate is derived from both amounts.">
            <Input id="toAmount" inputMode="decimal" value={draft.toAmount ?? ''} onChange={(e) => set({ toAmount: e.target.value })} required />
          </Field>
        ) : null}

        {kind === 'DIVIDEND' ? (
          <Field label="Withholding tax (optional)" htmlFor="withholdingTax" error={errors.withholdingTax ?? null}>
            <Input id="withholdingTax" inputMode="decimal" value={draft.withholdingTax ?? ''} onChange={(e) => set({ withholdingTax: e.target.value })} />
          </Field>
        ) : null}

        {kind === 'ADJUSTMENT' ? (
          <>
            <Field label="Balance" htmlFor="balance">
              <Select id="balance" value={draft.balance ?? 'CASH'} onChange={(e) => set({ balance: e.target.value as 'CASH' | 'CREDIT' })}>
                <option value="CASH">Own cash balance</option>
                <option value="CREDIT">Broker credit / bonus</option>
              </Select>
            </Field>
            <Field label="What is this difference?" htmlFor="adjustmentClass" error={errors.adjustmentClass ?? null} hint="Unexplained differences stay visible in every report until classified.">
              <Select id="adjustmentClass" value={draft.adjustmentClass ?? ''} onChange={(e) => set({ adjustmentClass: e.target.value as OperationDraft['adjustmentClass'] })} required>
                <option value="" disabled>
                  Choose…
                </option>
                <option value="PERFORMANCE">Missing trading/investment result (performance)</option>
                <option value="EXTERNAL">Missing deposit or withdrawal (my money)</option>
                <option value="THIRD_PARTY">Broker / third-party money</option>
                <option value="UNEXPLAINED">I don’t know yet (unexplained)</option>
              </Select>
            </Field>
          </>
        ) : null}

        <Field label="Date & time" htmlFor="occurredAt" error={errors.occurredAt ?? null}>
          <Input id="occurredAt" type="datetime-local" value={draft.occurredAt ?? ''} onChange={(e) => set({ occurredAt: e.target.value })} required />
        </Field>

        <Field label="Description" htmlFor="description" className="sm:col-span-2">
          <Input id="description" value={draft.description ?? ''} onChange={(e) => set({ description: e.target.value })} placeholder={kind === 'EXPENSE' ? 'e.g. Courses Monoprix' : ''} />
        </Field>
      </div>

      <details className="text-sm">
        <summary className="cursor-pointer text-xs text-muted">More details</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field label="Payee / counterparty" htmlFor="payee">
            <Input id="payee" value={draft.payee ?? ''} onChange={(e) => set({ payee: e.target.value })} />
          </Field>
          <Field label="Notes" htmlFor="notes" className="sm:col-span-2">
            <Textarea id="notes" value={draft.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} />
          </Field>
        </div>
      </details>

      {formError ? (
        <p className="rounded-lg bg-negative-soft px-3 py-2 text-sm text-negative" role="alert">
          {formError}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : editId ? 'Save changes' : 'Record'}
        </Button>
      </div>
    </form>
  );
}
