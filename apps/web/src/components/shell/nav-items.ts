import { ArrowLeftRight, BarChart3, CandlestickChart, FileUp, Goal, LayoutDashboard, PiggyBank, Settings, TrendingUp, Wallet } from 'lucide-react';

export const NAV = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/accounts', label: 'Accounts', icon: Wallet },
  { href: '/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { href: '/trading', label: 'Trading', icon: CandlestickChart },
  { href: '/investments', label: 'Investments', icon: TrendingUp },
  { href: '/budget', label: 'Budget', icon: PiggyBank },
  { href: '/goals', label: 'Goals', icon: Goal },
  { href: '/reports', label: 'Reports', icon: BarChart3 },
  { href: '/import', label: 'Import', icon: FileUp },
  { href: '/settings', label: 'Settings', icon: Settings },
] as const;

export function isActive(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}
