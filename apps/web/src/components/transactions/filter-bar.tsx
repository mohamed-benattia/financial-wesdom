'use client';
import { Search } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { TX_TYPE_LABEL } from '@/components/accounts/labels';
import { Checkbox, Input, Select } from '@/components/ui/field';
import { cn } from '@/lib/utils';
import type { EntryOptions } from '@/server/queries/options';

export const RANGE_LABEL: Record<string, string> = {
  month: 'This month',
  'last-month': 'Last month',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  ytd: 'Year to date',
  '12m': 'Last 12 months',
  all: 'All time',
};

/** One filter row above everything it scopes; state lives in the URL (shareable, bookmarkable). */
export function FilterBar({ options, showAccount = true }: { options: EntryOptions; showAccount?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const [q, setQ] = useState(params.get('q') ?? '');

  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, value] of Object.entries(patch)) {
      if (value === null || value === '') next.delete(k);
      else next.set(k, value);
    }
    start(() => router.replace(`${pathname}?${next.toString()}`, { scroll: false }));
  };

  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get('q') ?? '') !== q) update({ q });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  return (
    <div className={cn('flex flex-wrap items-center gap-2 transition-opacity', pending && 'opacity-60')}>
      <Select aria-label="Period" className="w-auto" value={params.get('range') ?? 'month'} onChange={(e) => update({ range: e.target.value })}>
        {Object.entries(RANGE_LABEL).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </Select>
      {showAccount ? (
        <Select aria-label="Account" className="w-auto max-w-56" value={params.get('account') ?? ''} onChange={(e) => update({ account: e.target.value })}>
          <option value="">All accounts</option>
          {options.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      ) : null}
      <Select aria-label="Category" className="w-auto max-w-56" value={params.get('category') ?? ''} onChange={(e) => update({ category: e.target.value })}>
        <option value="">All categories</option>
        {options.categories
          .filter((c) => !c.systemKey)
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.parentId ? '  ↳ ' : ''}
              {c.name}
            </option>
          ))}
      </Select>
      <Select aria-label="Type" className="w-auto" value={params.get('type') ?? ''} onChange={(e) => update({ type: e.target.value })}>
        <option value="">All types</option>
        {Object.entries(TX_TYPE_LABEL).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </Select>
      <div className="relative min-w-48 flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <Input aria-label="Search" placeholder="Search description, payee, notes…" className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <Checkbox label="Deleted" checked={params.get('deleted') === '1'} onChange={(e) => update({ deleted: e.target.checked ? '1' : null })} />
    </div>
  );
}
