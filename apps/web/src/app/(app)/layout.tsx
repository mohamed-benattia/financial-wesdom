import type { ReactNode } from 'react';
import { FormatProvider } from '@/components/format-context';
import { QuickAdd } from '@/components/operations/quick-add';
import { MobileMenu, Sidebar, ThemeToggle } from '@/components/shell/sidebar';
import { requireUser } from '@/server/auth/dal';
import { getDb } from '@/server/db';
import { loadEntryOptions } from '@/server/queries/options';
import { getSettings } from '@/server/services/reference';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const db = await getDb();
  const [settings, options] = await Promise.all([getSettings(db), loadEntryOptions(db)]);
  return (
    <FormatProvider value={{ locale: settings.locale, baseCurrency: settings.baseCurrency, timeZone: settings.timeZone }}>
      <div className="flex min-h-dvh">
        <Sidebar user={user} />
        <div className="min-w-0 flex-1">
          <header className="no-print sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-plane/85 px-4 backdrop-blur lg:px-8">
            <MobileMenu />
            <div className="flex-1" />
            <div className="lg:hidden">
              <ThemeToggle />
            </div>
            <QuickAdd options={options} />
          </header>
          <main className="mx-auto w-full max-w-7xl px-4 pb-24 pt-6 lg:px-8 lg:pb-10">{children}</main>
        </div>
      </div>
    </FormatProvider>
  );
}
