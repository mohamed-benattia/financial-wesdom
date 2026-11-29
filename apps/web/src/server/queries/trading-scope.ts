import 'server-only';
import type { PortfolioContext } from './portfolio';

export interface TradingScope {
  accounts: Array<{ id: string; name: string; currency: string }>;
  selected: string; // account id or 'all'
  accountIds: string[];
  currency: string;
}

/** One trading account, or all trading accounts sharing the first account's currency (amounts are never summed across currencies). */
export function resolveTradingScope(pc: PortfolioContext, param: string | undefined): TradingScope | null {
  const trading = pc.accounts.filter((a) => a.isTrading && !a.archivedAt).map((a) => ({ id: a.id, name: a.name, currency: a.currency }));
  if (trading.length === 0) return null;
  const chosen = trading.find((a) => a.id === param);
  if (chosen) return { accounts: trading, selected: chosen.id, accountIds: [chosen.id], currency: chosen.currency };
  const currency = trading[0]!.currency;
  return { accounts: trading, selected: 'all', accountIds: trading.filter((a) => a.currency === currency).map((a) => a.id), currency };
}
