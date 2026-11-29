'use client';
import { Archive, ArchiveRestore, CircleCheck, Ellipsis, Link2, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { deleteGoalAction, saveGoalAction, setAllocationsAction, setGoalStatusAction } from '@/app/(app)/goals/actions';
import { useFormat } from '@/components/format-context';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { formatMoney } from '@/lib/format';
import type { GoalFormValues } from '@/server/queries/goals';


export interface FundingAccount {
  id: string;
  name: string;
  value: string | null;
}

/** Account id → percentage already earmarked by other live goals (exact decimal string). */
export type UsedElsewhere = Record<string, string>;

type Fields = Record<string, string | undefined>;

function GoalForm({ initial, parents, onDone }: { initial?: GoalFormValues; parents: Array<{ id: string; name: string }>; onDone: () => void }) {
  const [v, setV] = useState<Fields>({
    name: initial?.name ?? '',
    parentId: initial?.parentId ?? '',
    targetAmount: initial?.target ?? '',
    targetDate: initial?.targetDate ?? '',
    priority: String(initial?.priority ?? 3),
    monthlyTarget: initial?.monthlyTarget ?? '',
    manualAmount: initial?.manualAmount ?? '',
    notes: initial?.notes ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const set = (k: string, value: string) => setV((x) => ({ ...x, [k]: value }));
  const parentOptions = parents.filter((p) => p.id !== initial?.id);
  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveGoalAction(initial?.id ?? null, {
            name: v.name,
            parentId: v.parentId || null,
            targetAmount: v.targetAmount,
            targetDate: v.targetDate ?? '',
            priority: Number(v.priority),
            monthlyTarget: v.monthlyTarget,
            manualAmount: v.manualAmount,
            notes: v.notes,
          });
          if (r.ok) {
            toast.success(r.message ?? 'Saved');
            onDone();
          } else {
            setErrors(r.fields ?? {});
            toast.error(r.error ?? 'Not saved');
          }
        });
      }}
    >
      <Field label="Name" htmlFor="g-name" error={errors.name} className="sm:col-span-2">
        <Input id="g-name" value={v.name} onChange={(e) => set('name', e.target.value)} placeholder="Wedding, emergency fund, house deposit…" required maxLength={80} />
      </Field>
      <Field label="Target amount" htmlFor="g-target" error={errors.targetAmount} hint="Leave empty if not decided yet — it is shown as “no target”, never as 0.">
        <Input id="g-target" inputMode="decimal" value={v.targetAmount} onChange={(e) => set('targetAmount', e.target.value)} />
      </Field>
      <Field label="Deadline" htmlFor="g-date" error={errors.targetDate}>
        <Input id="g-date" type="date" value={v.targetDate} onChange={(e) => set('targetDate', e.target.value)} />
      </Field>
      <Field label="Priority" htmlFor="g-priority" hint="1 = highest. Fixed-amount funding is served in this order.">
        <Select id="g-priority" value={v.priority} onChange={(e) => set('priority', e.target.value)}>
          {[1, 2, 3, 4, 5].map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Planned monthly contribution" htmlFor="g-monthly" error={errors.monthlyTarget} hint="Used for projections only until real contributions exist.">
        <Input id="g-monthly" inputMode="decimal" value={v.monthlyTarget} onChange={(e) => set('monthlyTarget', e.target.value)} />
      </Field>
      {initial?.hasChildren ? null : (
        <Field label="Part of" htmlFor="g-parent" hint="Optional parent goal (e.g. “Wedding” → reception, rings, honeymoon).">
          <Select id="g-parent" value={v.parentId} onChange={(e) => set('parentId', e.target.value)}>
            <option value="">— top-level goal —</option>
            {parentOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Held outside tracked accounts" htmlFor="g-manual" error={errors.manualAmount} hint="Optional (e.g. cash at home). Shown as unverified — prefer funding from accounts.">
        <Input id="g-manual" inputMode="decimal" value={v.manualAmount} onChange={(e) => set('manualAmount', e.target.value)} />
      </Field>
      <Field label="Notes" htmlFor="g-notes" className="sm:col-span-2">
        <Textarea id="g-notes" rows={2} value={v.notes} onChange={(e) => set('notes', e.target.value)} />
      </Field>
      <div className="flex justify-end sm:col-span-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {initial ? 'Save' : 'Create goal'}
        </Button>
      </div>
    </form>
  );
}

export function NewGoalButton({ parents }: { parents: Array<{ id: string; name: string }> }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="primary" onClick={() => setOpen(true)}>
        <Plus /> New goal
      </Button>
      <DialogContent title="New goal" description="Progress will come from the accounts you link to it — amounts are never typed in twice.">
        <GoalForm parents={parents} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function FundingForm({ goal, accounts, usedElsewhere, onDone }: { goal: GoalFormValues; accounts: FundingAccount[]; usedElsewhere: UsedElsewhere; onDone: () => void }) {
  const { locale, baseCurrency } = useFormat();
  const [rows, setRows] = useState(goal.allocations.length ? goal.allocations : [{ accountId: '', mode: 'PERCENT', value: '100' }]);
  const [pending, start] = useTransition();
  const update = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((r) => r.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await setAllocationsAction(
            goal.id,
            rows.filter((x) => x.accountId),
          );
          if (r.ok) {
            toast.success(r.message ?? 'Saved');
            onDone();
          } else toast.error(r.error ?? 'Not saved');
        });
      }}
    >
      <p className="text-xs text-muted">
        Earmark a share of an account (e.g. 100 % of a Livret A, 50 % of a PEG) or a fixed amount. An account can't be earmarked beyond 100 % across goals, so the same money never counts twice. Moving money
        between two accounts funding the same goal changes nothing.
      </p>
      {rows.map((row, i) => {
        const acc = accounts.find((a) => a.id === row.accountId);
        const used = row.accountId ? usedElsewhere[row.accountId] : undefined;
        return (
          <div key={i} className="flex flex-col gap-1">
            <div className="grid grid-cols-[1fr_9.5rem_7rem_auto] items-end gap-2">
              <Field label={i === 0 ? 'Account' : ''} htmlFor={`f-acc-${i}`}>
                <Select id={`f-acc-${i}`} value={row.accountId} onChange={(e) => update(i, { accountId: e.target.value })} required>
                  <option value="" disabled>
                    Choose…
                  </option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id} disabled={rows.some((r, n) => n !== i && r.accountId === a.id)}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={i === 0 ? 'Mode' : ''} htmlFor={`f-mode-${i}`}>
                <Select id={`f-mode-${i}`} value={row.mode} onChange={(e) => update(i, { mode: e.target.value })}>
                  <option value="PERCENT">Share (%)</option>
                  <option value="AMOUNT">Fixed amount</option>
                </Select>
              </Field>
              <Field label={i === 0 ? 'Value' : ''} htmlFor={`f-val-${i}`}>
                <Input id={`f-val-${i}`} inputMode="decimal" value={row.value} onChange={(e) => update(i, { value: e.target.value })} required aria-label={row.mode === 'PERCENT' ? 'Percent of the account' : 'Amount'} />
              </Field>
              <Button type="button" size="icon" variant="ghost" aria-label="Remove this account" onClick={() => setRows((r) => r.filter((_, n) => n !== i))}>
                <X />
              </Button>
            </div>
            {acc ? (
              <p className="text-[11px] text-muted">
                Value today {formatMoney(acc.value, { locale, currency: baseCurrency })}
                {used ? ` · ${used} % already earmarked by other goals` : ' · not earmarked elsewhere'}
              </p>
            ) : null}
          </div>
        );
      })}
      <div className="flex justify-between gap-2">
        <Button type="button" size="sm" onClick={() => setRows((r) => [...r, { accountId: '', mode: 'PERCENT', value: '100' }])}>
          <Plus /> Add an account
        </Button>
        <Button type="submit" variant="primary" disabled={pending}>
          Save funding
        </Button>
      </div>
    </form>
  );
}

export function GoalActions({ goal, parents, accounts, usedElsewhere }: { goal: GoalFormValues; parents: Array<{ id: string; name: string }>; accounts: FundingAccount[]; usedElsewhere: UsedElsewhere }) {
  const [dialog, setDialog] = useState<'edit' | 'funding' | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok?: boolean; message?: string; error?: string }>) =>
    start(async () => {
      const r = await fn();
      if (r.ok) toast.success(r.message ?? 'Done');
      else toast.error(r.error ?? 'Failed');
    });
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button size="icon" variant="ghost" aria-label={`Actions for ${goal.name}`} disabled={pending}>
            <Ellipsis />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <MenuItem onSelect={() => setDialog('funding')}>
            <Link2 /> Funding accounts…
          </MenuItem>
          <MenuItem onSelect={() => setDialog('edit')}>
            <Pencil /> Edit…
          </MenuItem>
          <MenuSeparator />
          {goal.status === 'ARCHIVED' ? (
            <MenuItem onSelect={() => run(() => setGoalStatusAction(goal.id, 'ACTIVE'))}>
              <ArchiveRestore /> Restore
            </MenuItem>
          ) : (
            <>
              {goal.status === 'ACHIEVED' ? (
                <MenuItem onSelect={() => run(() => setGoalStatusAction(goal.id, 'ACTIVE'))}>
                  <RotateCcw /> Reopen
                </MenuItem>
              ) : (
                <MenuItem onSelect={() => run(() => setGoalStatusAction(goal.id, 'ACHIEVED'))}>
                  <CircleCheck /> Mark as completed
                </MenuItem>
              )}
              <MenuItem onSelect={() => run(() => setGoalStatusAction(goal.id, 'ARCHIVED'))}>
                <Archive /> Archive (release funding)
              </MenuItem>
            </>
          )}
          <MenuItem
            className="text-negative"
            onSelect={() => {
              if (window.confirm(`Delete “${goal.name}”?${goal.hasChildren ? ' Its sub-goals are kept as top-level goals.' : ''} No transaction or account is affected.`)) run(() => deleteGoalAction(goal.id));
            }}
          >
            <Trash2 /> Delete
          </MenuItem>
        </MenuContent>
      </Menu>
      <Dialog open={dialog === 'edit'} onOpenChange={(o) => setDialog(o ? 'edit' : null)}>
        <DialogContent title={`Edit “${goal.name}”`}>
          <GoalForm initial={goal} parents={parents} onDone={() => setDialog(null)} />
        </DialogContent>
      </Dialog>
      <Dialog open={dialog === 'funding'} onOpenChange={(o) => setDialog(o ? 'funding' : null)}>
        <DialogContent title={`Funding for “${goal.name}”`} wide>
          <FundingForm goal={goal} accounts={accounts} usedElsewhere={usedElsewhere} onDone={() => setDialog(null)} />
        </DialogContent>
      </Dialog>
    </>
  );
}
