'use client';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/trading', label: 'Overview & journal' },
  { href: '/trading/calendar', label: 'Calendar' },
  { href: '/trading/analytics', label: 'Analytics & behaviour' },
];

export function TradingNav({ accounts, selected }: { accounts: Array<{ id: string; name: string; currency: string }>; selected: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const withAccount = (href: string, account: string) => {
    const p = new URLSearchParams(params.toString());
    p.set('account', account);
    return `${href}?${p.toString()}`;
  };
  const currencies = new Set(accounts.map((a) => a.currency));
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <nav className="inline-flex rounded-lg border border-line bg-surface-2 p-0.5">
        {TABS.map((t) => (
          <Link key={t.href} href={withAccount(t.href, selected)} className={cn('rounded-md px-3 py-1.5 text-xs font-medium', pathname === t.href ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink')}>
            {t.label}
          </Link>
        ))}
      </nav>
      <div className="flex flex-wrap items-center gap-1.5">
        {accounts.length > 1 ? (
          <Link href={withAccount(pathname, 'all')} className={cn('rounded-full border px-3 py-1 text-xs', selected === 'all' ? 'border-accent bg-accent-soft text-ink' : 'border-line text-ink-2')}>
            All{currencies.size > 1 ? ` (${accounts[0]!.currency})` : ''}
          </Link>
        ) : null}
        {accounts.map((a) => (
          <Link key={a.id} href={withAccount(pathname, a.id)} className={cn('rounded-full border px-3 py-1 text-xs', selected === a.id ? 'border-accent bg-accent-soft text-ink' : 'border-line text-ink-2')}>
            {a.name}
          </Link>
        ))}
      </div>
    </div>
  );
}
