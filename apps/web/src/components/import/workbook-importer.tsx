'use client';
import { AlertTriangle, CircleCheck, Info, OctagonAlert, Upload } from 'lucide-react';
import Link from 'next/link';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { analyzeWorkbookAction, commitWorkbookAction } from '@/app/(app)/import/actions';
import { useFormat } from '@/components/format-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox, Field, Input, Select } from '@/components/ui/field';
import { formatDate, formatMoney, formatMonth } from '@/lib/format';
import type { WorkbookAnalysis } from '@/server/importers/workbook';

interface Opt {
  id: string;
  name: string;
  nature?: string;
  parentId?: string | null;
}

const ICON = { error: OctagonAlert, warning: AlertTriangle, info: Info } as const;
const TONE = { error: 'text-negative', warning: 'text-warning', info: 'text-ink-2' } as const;

export function WorkbookImporter({ categories, accounts, ledgerStartDate }: { categories: Opt[]; accounts: Opt[]; ledgerStartDate: string | null }) {
  const { locale } = useFormat();
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<WorkbookAnalysis | null>(null);
  const [catMap, setCatMap] = useState<Record<string, string>>({});
  const [accMap, setAccMap] = useState<Record<string, string>>({});
  const [months, setMonths] = useState<string[]>([]);
  const [importActuals, setImportActuals] = useState(true);
  const [goals, setGoals] = useState<'MARRIAGE_SHEET' | 'LONG_TERM_SHEET' | 'BOTH' | 'NONE'>('MARRIAGE_SHEET');
  const [recurringAccount, setRecurringAccount] = useState(accounts[0]?.id ?? '');
  const [recurringItems, setRecurringItems] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ counts?: Record<string, number>; skipped?: string[] } | null>(null);
  const [pending, start] = useTransition();

  const analyze = () =>
    start(async () => {
      if (!file) return;
      const form = new FormData();
      form.set('file', file);
      const r = await analyzeWorkbookAction(form);
      if (!r.ok || !r.analysis) {
        toast.error(r.error ?? 'Could not read the workbook');
        return;
      }
      setAnalysis(r.analysis);
      setCatMap(r.suggestions?.categories ?? {});
      setAccMap(r.suggestions?.accounts ?? {});
      setMonths(r.analysis.months.map((m) => m.month));
      setResult(null);
    });

  const commit = () =>
    start(async () => {
      if (!file || !analysis) return;
      const form = new FormData();
      form.set('file', file);
      const items = Object.entries(recurringItems)
        .filter(([, categoryId]) => categoryId)
        .map(([label, categoryId]) => ({ label, categoryId }));
      form.set(
        'options',
        JSON.stringify({
          categoryMap: catMap,
          accountMap: accMap,
          months,
          importActuals,
          goals,
          recurring: items.length && recurringAccount ? { accountId: recurringAccount, dayOfMonth: 5, items } : null,
        }),
      );
      const r = await commitWorkbookAction(form);
      if (!r.ok) {
        toast.error(r.error ?? 'Import failed');
        return;
      }
      toast.success('Import complete');
      setResult({ counts: r.counts, skipped: r.skipped });
    });

  const incomeCats = categories.filter((c) => c.nature === 'INCOME' || c.nature === 'EMPLOYER_CONTRIBUTION');
  const expenseCats = categories.filter((c) => c.nature === 'EXPENSE' || c.nature === 'TAX');
  const labelSelect = (key: string, label: string, options: Opt[], map: Record<string, string>, setMap: (m: Record<string, string>) => void) => (
    <div key={key} className="grid grid-cols-[1fr_1fr] items-center gap-3 py-1.5 text-sm">
      <span className="truncate text-ink">{label}</span>
      <Select aria-label={`Map ${label}`} value={map[key] ?? 'skip'} onChange={(e) => setMap({ ...map, [key]: e.target.value })}>
        <option value="skip">— don't import —</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.parentId ? '↳ ' : ''}
            {o.name}
          </option>
        ))}
      </Select>
    </div>
  );
  const uniqueKeys = (labels: string[]) => {
    const seen = new Map<string, string>();
    for (const l of labels) {
      const key = l.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (!seen.has(key)) seen.set(key, l);
    }
    return [...seen.entries()];
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Budget workbook (.xlsx)" htmlFor="wb-file" hint="Your original file is not modified and is not stored — only the data you confirm below is imported.">
          <Input id="wb-file" type="file" accept=".xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <Button variant="primary" disabled={!file || pending} onClick={analyze}>
          <Upload /> Analyse
        </Button>
      </div>

      {analysis ? (
        <>
          <section className="rounded-xl border border-line bg-surface p-5">
            <h3 className="text-sm font-semibold text-ink">What was found</h3>
            <p className="mt-1 text-xs text-muted">
              {analysis.months.length} monthly sheets · {analysis.months.filter((m) => m.hasActuals).length} with recorded actuals · {analysis.goals.length} goals · {analysis.recurring.length} recurring costs
              {analysis.modifiedAt ? ` · file last saved ${formatDate(analysis.modifiedAt, { locale })} (balances in it are as of that date and unverified)` : ''}
            </p>
            <ul className="mt-3 flex flex-col gap-1.5">
              {analysis.issues.map((i, n) => {
                const Icon = ICON[i.severity];
                return (
                  <li key={n} className={`flex gap-2 text-xs ${TONE[i.severity]}`}>
                    <Icon className="mt-0.5 size-3.5 shrink-0" />
                    <span>
                      {i.message}
                      {i.cell ? <span className="text-muted"> ({i.sheet ? `${i.sheet}!` : ''}{i.cell})</span> : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-line bg-surface p-5">
              <h3 className="mb-2 text-sm font-semibold text-ink">Categories</h3>
              {uniqueKeys(analysis.labels.income).filter(([k]) => k !== 'trading').map(([k, l]) => labelSelect(k, `${l} (income)`, incomeCats, catMap, setCatMap))}
              {uniqueKeys(analysis.labels.expenses).map(([k, l]) => labelSelect(k, l, expenseCats, catMap, setCatMap))}
            </div>
            <div className="rounded-xl border border-line bg-surface p-5">
              <h3 className="mb-2 text-sm font-semibold text-ink">Savings targets → your accounts</h3>
              <p className="mb-2 text-xs text-muted">Create the accounts first (no balance is taken from the workbook). "Trading" income becomes "capital moved in" from this account.</p>
              {uniqueKeys([...analysis.labels.savings, 'Trading']).map(([k, l]) => labelSelect(k, l, accounts, accMap, setAccMap))}
            </div>
          </section>

          <section className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-line bg-surface p-5">
              <h3 className="mb-2 text-sm font-semibold text-ink">Months</h3>
              <div className="grid grid-cols-2 gap-1.5">
                {analysis.months.map((m) => (
                  <Checkbox
                    key={m.month}
                    label={
                      <span className="capitalize">
                        {formatMonth(m.month, locale)} {m.hasActuals ? <Badge tone="accent">{m.partial ? 'partial actuals' : 'actuals'}</Badge> : null}
                      </span>
                    }
                    checked={months.includes(m.month)}
                    onChange={(e) => setMonths(e.target.checked ? [...months, m.month] : months.filter((x) => x !== m.month))}
                  />
                ))}
              </div>
              <div className="mt-4 border-t border-line pt-3">
                <Checkbox label="Import recorded actuals as monthly figures" checked={importActuals} onChange={(e) => setImportActuals(e.target.checked)} />
                <p className="mt-1 text-xs text-muted">
                  {ledgerStartDate
                    ? `Only for months before ${formatDate(ledgerStartDate, { locale })} (your transaction tracking start). Zeros are treated as "not recorded".`
                    : 'Set "Transaction tracking starts on" in Settings first, so imported figures and recorded transactions never overlap.'}
                </p>
              </div>
            </div>
            <div className="rounded-xl border border-line bg-surface p-5">
              <h3 className="mb-2 text-sm font-semibold text-ink">Goals</h3>
              <Select aria-label="Goals to import" value={goals} onChange={(e) => setGoals(e.target.value as typeof goals)}>
                <option value="MARRIAGE_SHEET">From the "Marriage" sheet (wedding broken down)</option>
                <option value="LONG_TERM_SHEET">From "Objectifs long terme"</option>
                <option value="BOTH">Both (you will merge them)</option>
                <option value="NONE">Don't import goals</option>
              </Select>
              <p className="mt-1 text-xs text-muted">Targets and deadlines only. Current amounts are never typed in: link the accounts that hold the money (no double counting).</p>
              <h3 className="mb-2 mt-5 text-sm font-semibold text-ink">Recurring costs</h3>
              <Field label="Paid from" htmlFor="wb-rec-account">
                <Select id="wb-rec-account" value={recurringAccount} onChange={(e) => setRecurringAccount(e.target.value)}>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="mt-2">
                {analysis.recurring.map((r) => (
                  <div key={r.label} className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 py-1 text-sm">
                    <span className="truncate">{r.label}</span>
                    <span className="text-xs text-muted">{formatMoney(r.amount, { locale, currency: 'EUR' })}</span>
                    <Select aria-label={`Category for ${r.label}`} value={recurringItems[r.label] ?? ''} onChange={(e) => setRecurringItems({ ...recurringItems, [r.label]: e.target.value })}>
                      <option value="">— skip —</option>
                      {expenseCats.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.parentId ? '↳ ' : ''}
                          {c.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                ))}
              </div>
            </div>
          </section>

          <div className="flex items-center justify-end gap-3">
            <Button variant="primary" size="lg" disabled={pending || months.length === 0} onClick={commit}>
              {pending ? 'Importing…' : 'Import'}
            </Button>
          </div>
        </>
      ) : null}

      {result ? (
        <section className="rounded-xl border border-positive/30 bg-positive-soft p-5 text-sm">
          <p className="flex items-center gap-2 font-semibold text-positive">
            <CircleCheck className="size-4" /> Imported: {result.counts?.planLines ?? 0} plan lines, {result.counts?.monthlyFigures ?? 0} monthly figures, {result.counts?.goals ?? 0} goals, {result.counts?.recurring ?? 0} recurring items.
          </p>
          {result.skipped?.length ? (
            <ul className="mt-2 list-disc pl-5 text-xs text-ink-2">
              {result.skipped.slice(0, 12).map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          ) : null}
          <p className="mt-3">
            <Link href="/budget?month=2026-10" className="text-accent underline">
              Open the budget
            </Link>{' '}
            ·{' '}
            <Link href="/goals" className="text-accent underline">
              Link goals to accounts
            </Link>
          </p>
        </section>
      ) : null}
    </div>
  );
}
