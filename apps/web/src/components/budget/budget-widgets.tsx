'use client';
import { Check, Plus, SkipForward, Trash2 } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import {
  confirmOccurrenceAction,
  copyMonthAction,
  deleteBudgetLineAction,
  saveReviewAction,
  skipOccurrenceAction,
  upsertBudgetLineAction,
} from '@/app/(app)/budget/actions';
import { useFormat } from '@/components/format-context';
import { Money } from '@/components/money';
import { QualityBadge } from '@/components/quality';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { formatDate, toChartNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ActionState } from '@/server/actions';
import type { BudgetLineDTO, BudgetViewDTO } from '@/server/queries/budget';

function useRun() {
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<ActionState>, onOk?: () => void) =>
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(r.message ?? 'Saved');
        onOk?.();
      } else toast.error(r.error ?? 'Not saved');
    });
  return { pending, run };
}

/** Progress meter: same-ramp track; expenses turn red only when the plan is exceeded. */
function Meter({ line }: { line: BudgetLineDTO }) {
  const p = toChartNumber(line.progress);
  if (p === null) return <span className="h-1.5 w-full rounded-full bg-surface-2" />;
  const over = line.kind === 'EXPENSE' && p > 1;
  return (
    <span className="relative block h-1.5 w-full rounded-full bg-accent-soft" title={`${Math.round(p * 100)} %`}>
      <span className={cn('absolute left-0 top-0 h-full rounded-full', over ? 'bg-negative' : 'bg-accent')} style={{ width: `${Math.min(100, p * 100)}%` }} />
    </span>
  );
}

export function BudgetSection({ title, kind, lines, planned, actual, month }: { title: string; kind: string; lines: BudgetLineDTO[]; planned: string; actual: BudgetViewDTO['sections']['income']['actual']; month: string }) {
  const { run, pending } = useRun();
  const [editing, setEditing] = useState<Record<string, string>>({});
  if (lines.length === 0) return null;
  const save = (l: BudgetLineDTO) => {
    const value = editing[l.id];
    if (value === undefined || value === l.planned) return;
    run(() => upsertBudgetLineAction({ month, kind: l.kind, categoryId: l.categoryId, accountId: l.accountId, label: l.label, planned: value }), () => setEditing((x) => ({ ...x, [l.id]: undefined as never })));
  };
  return (
    <section className="rounded-xl border border-line bg-surface">
      <header className="flex items-center justify-between px-5 pt-4">
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
        <span className="flex items-center gap-2 text-sm">
          <QualityBadge quality={actual.quality} compact />
          <Money value={actual.value} /> <span className="text-muted">/ <Money value={planned} tone="muted" /></span>
        </span>
      </header>
      <ul className="mt-2 divide-y divide-line">
        {lines.map((l) => (
          <li key={l.id} className="grid grid-cols-[1fr_7rem_7rem] items-center gap-3 px-5 py-2.5 text-sm sm:grid-cols-[1fr_7.5rem_7rem_6rem_2rem]">
            <div className="min-w-0">
              <p className="truncate text-ink">{l.label}</p>
              <div className="mt-1 flex items-center gap-2">
                <Meter line={l} />
              </div>
              <p className="mt-0.5 text-[11px] text-muted">
                {l.source === 'MANUAL' ? <Badge>monthly figure</Badge> : null}
                {l.source === 'LEDGER+MANUAL' ? <Badge tone="warning">ledger + monthly figure</Badge> : null}
                {l.expectedRecurring !== '0' ? <span className="ml-1">+ <Money value={l.expectedRecurring} tone="muted" /> expected (recurring, not yet confirmed)</span> : null}
              </p>
            </div>
            <Input
              aria-label={`Planned ${l.label}`}
              inputMode="decimal"
              className="h-8 text-right"
              value={editing[l.id] ?? l.planned}
              onChange={(e) => setEditing((x) => ({ ...x, [l.id]: e.target.value }))}
              onBlur={() => save(l)}
              onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
              disabled={pending}
            />
            <span className="text-right">
              {l.actual.value === null ? <span className="text-muted" title={l.actual.quality.issues.map((i) => i.message).join(' · ')}>—</span> : <Money value={l.actual.value} />}
            </span>
            <span className="hidden text-right text-xs sm:block">
              {l.variance === null ? '—' : kind === 'EXPENSE' ? <Money value={l.variance} tone="pnl" className={toChartNumber(l.variance)! > 0 ? '!text-negative' : '!text-positive'} /> : <Money value={l.variance} tone="pnl" />}
            </span>
            <Button size="icon" variant="ghost" className="hidden sm:inline-flex" aria-label={`Remove ${l.label}`} onClick={() => run(() => deleteBudgetLineAction(l.id))}>
              <Trash2 />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AddLineDialog({ month, categories, accounts }: { month: string; categories: Array<{ id: string; name: string; nature: string; parentId: string | null }>; accounts: Array<{ id: string; name: string }> }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('EXPENSE');
  const [ref, setRef] = useState('');
  const [planned, setPlanned] = useState('');
  const { run, pending } = useRun();
  const byCategory = kind === 'INCOME' || kind === 'EXPENSE';
  const natures = kind === 'INCOME' ? ['INCOME', 'EMPLOYER_CONTRIBUTION'] : ['EXPENSE', 'TAX'];
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button onClick={() => setOpen(true)}>
        <Plus /> Add line
      </Button>
      <DialogContent title="Add a plan line">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => upsertBudgetLineAction({ month, kind, planned, ...(byCategory ? { categoryId: ref } : { accountId: ref }) }), () => {
              setOpen(false);
              setPlanned('');
              setRef('');
            });
          }}
        >
          <Field label="Type" htmlFor="bl-kind">
            <Select id="bl-kind" value={kind} onChange={(e) => { setKind(e.target.value); setRef(''); }}>
              <option value="INCOME">Income</option>
              <option value="EXPENSE">Expense</option>
              <option value="SAVINGS">Savings / investment contribution</option>
              <option value="TRANSFER_IN">Money taken out of an account (e.g. trading withdrawal) — not income</option>
            </Select>
          </Field>
          <Field label={byCategory ? 'Category' : 'Account'} htmlFor="bl-ref">
            <Select id="bl-ref" value={ref} onChange={(e) => setRef(e.target.value)} required>
              <option value="" disabled>
                Choose…
              </option>
              {byCategory
                ? categories.filter((c) => natures.includes(c.nature)).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.parentId ? '↳ ' : ''}
                      {c.name}
                    </option>
                  ))
                : accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
            </Select>
          </Field>
          <Field label="Planned amount" htmlFor="bl-planned">
            <Input id="bl-planned" inputMode="decimal" value={planned} onChange={(e) => setPlanned(e.target.value)} required />
          </Field>
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={pending}>
              Add
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CopyMonthButton({ from, to }: { from: string; to: string }) {
  const { run, pending } = useRun();
  return (
    <Button disabled={pending} onClick={() => run(() => copyMonthAction(from, to))}>
      Copy plan from {from}
    </Button>
  );
}

export function RecurringList({ items }: { items: BudgetViewDTO['forecast'] }) {
  const { locale } = useFormat();
  const { run, pending } = useRun();
  if (items.length === 0) return <p className="text-sm text-muted">No recurring items this month. Add them in the Recurring section below.</p>;
  return (
    <ul className="divide-y divide-line">
      {items.map((f) => (
        <li key={`${f.ruleId}-${f.date}`} className="flex items-center justify-between gap-3 py-2 text-sm">
          <span className="min-w-0">
            <span className="text-ink">{f.name}</span> <span className="text-xs text-muted">{formatDate(f.date, { locale })}</span>
          </span>
          <span className="flex items-center gap-2">
            <Money value={f.kind === 'INCOME' ? f.amount : `-${f.amount}`} currency={f.currency} tone={f.kind === 'TRANSFER' ? 'plain' : 'pnl'} />
            {f.status === 'CONFIRMED' ? <Badge tone="positive">recorded</Badge> : null}
            {f.status === 'SKIPPED' ? <Badge>skipped</Badge> : null}
            {f.status === 'DUE' || f.status === 'UPCOMING' ? (
              <>
                <Badge tone={f.status === 'DUE' ? 'warning' : 'neutral'}>{f.status === 'DUE' ? 'due' : 'upcoming'}</Badge>
                <Button size="icon" variant="ghost" aria-label={`Confirm ${f.name}`} disabled={pending} onClick={() => run(() => confirmOccurrenceAction({ ruleId: f.ruleId, occurrenceDate: f.date }))}>
                  <Check />
                </Button>
                <Button size="icon" variant="ghost" aria-label={`Skip ${f.name}`} disabled={pending} onClick={() => run(() => skipOccurrenceAction(f.ruleId, f.date))}>
                  <SkipForward />
                </Button>
              </>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ReviewForm({ month, initial }: { month: string; initial: BudgetViewDTO['review'] }) {
  const [v, setV] = useState({ wentWell: initial?.wentWell ?? '', overBudget: initial?.overBudget ?? '', why: initial?.why ?? '', nextActions: initial?.nextActions ?? '', tradingReview: initial?.tradingReview ?? '' });
  const { run, pending } = useRun();
  const field = (k: keyof typeof v, label: string) => (
    <Field label={label} htmlFor={`rv-${k}`}>
      <Textarea id={`rv-${k}`} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    </Field>
  );
  return (
    <form
      className="grid gap-4 md:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveReviewAction({ month, ...v }));
      }}
    >
      {field('wentWell', 'What went well')}
      {field('overBudget', 'What went over budget')}
      {field('why', 'Why')}
      {field('nextActions', 'Actions for next month')}
      <div className="md:col-span-2">{field('tradingReview', 'Trading review of the month')}</div>
      <div className="flex justify-end md:col-span-2">
        <Button type="submit" variant="primary" disabled={pending}>
          Save review
        </Button>
      </div>
    </form>
  );
}
