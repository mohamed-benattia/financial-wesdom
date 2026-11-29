'use client';
import { LogOut, Menu as MenuIcon, Moon, Sun } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTheme } from 'next-themes';
import { useState } from 'react';
import { logoutAction } from '@/app/login/actions';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { NAV, isActive } from './nav-items';

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col gap-0.5">
      {NAV.map(({ href, label, icon: Icon }) => (
        <Link
          key={href}
          href={href}
          onClick={onNavigate}
          className={cn(
            'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
            isActive(pathname, href) ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-ink-2 hover:bg-surface hover:text-ink',
          )}
        >
          <Icon className="size-4 text-muted" />
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <button
      type="button"
      onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
      className="rounded-lg p-2 text-muted hover:bg-surface hover:text-ink"
      aria-label="Toggle dark mode"
    >
      <Sun className="hidden size-4 dark:block" />
      <Moon className="size-4 dark:hidden" />
    </button>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2 px-3">
      <div className="grid size-7 place-items-center rounded-lg bg-accent text-xs font-bold text-white">F</div>
      <span className="text-sm font-semibold text-ink">Command Center</span>
    </Link>
  );
}

export function Sidebar({ user }: { user: { name: string | null; email: string } }) {
  return (
    <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col justify-between border-r border-line px-3 py-4 lg:flex">
      <div className="flex flex-col gap-6">
        <Brand />
        <NavLinks />
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
        <div className="min-w-0 px-2">
          <p className="truncate text-xs font-medium text-ink">{user.name ?? 'Owner'}</p>
          <p className="truncate text-[11px] text-muted">{user.email}</p>
        </div>
        <div className="flex items-center">
          <ThemeToggle />
          <form action={logoutAction}>
            <button type="submit" className="rounded-lg p-2 text-muted hover:bg-surface hover:text-ink" aria-label="Sign out">
              <LogOut className="size-4" />
            </button>
          </form>
        </div>
      </div>
    </aside>
  );
}

export function MobileMenu() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <button type="button" onClick={() => setOpen(true)} className="rounded-lg p-2 text-ink-2 hover:bg-surface lg:hidden" aria-label="Open menu">
        <MenuIcon className="size-5" />
      </button>
      <DialogContent title="Menu">
        <NavLinks onNavigate={() => setOpen(false)} />
        <form action={logoutAction} className="mt-4 border-t border-line pt-4">
          <button type="submit" className="flex items-center gap-2 text-sm text-ink-2">
            <LogOut className="size-4" /> Sign out
          </button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
