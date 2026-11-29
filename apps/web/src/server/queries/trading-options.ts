import 'server-only';
import { asc, desc, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { accounts, instruments, strategies, tags, tradeIdeas } from '../db/schema';

export interface TradingOptions {
  accounts: Array<{ id: string; name: string; currency: string }>;
  instruments: Array<{ id: string; symbol: string; quoteCurrency: string; contractSize: string | null }>;
  strategies: string[];
  tags: Array<{ id: string; name: string; color: string | null; kind: string }>;
  recentIdeas: Array<{ id: string; label: string }>;
}

export async function loadTradingOptions(db: DbOrTx): Promise<TradingOptions> {
  const [accs, insts, strats, tagRows, ideas] = await Promise.all([
    db.select({ id: accounts.id, name: accounts.name, currency: accounts.currency }).from(accounts).where(eq(accounts.isTrading, true)).orderBy(asc(accounts.name)),
    db.select().from(instruments).orderBy(asc(instruments.symbol)),
    db.select().from(strategies).where(isNull(strategies.archivedAt)).orderBy(asc(strategies.name)),
    db.select().from(tags).where(eq(tags.isActive, true)).orderBy(asc(tags.sortOrder), asc(tags.name)),
    db.select({ id: tradeIdeas.id, instrumentId: tradeIdeas.instrumentId, direction: tradeIdeas.direction, createdAt: tradeIdeas.createdAt, session: tradeIdeas.session }).from(tradeIdeas).where(isNull(tradeIdeas.deletedAt)).orderBy(desc(tradeIdeas.createdAt)).limit(40),
  ]);
  const symbol = new Map(insts.map((i) => [i.id, i.symbol]));
  return {
    accounts: accs,
    instruments: insts.map((i) => ({ id: i.id, symbol: i.symbol, quoteCurrency: i.quoteCurrency, contractSize: i.contractSize })),
    strategies: strats.map((s) => s.name),
    tags: tagRows.map((t) => ({ id: t.id, name: t.name, color: t.color, kind: t.kind })),
    recentIdeas: ideas.map((i) => ({
      id: i.id,
      label: `${i.instrumentId ? symbol.get(i.instrumentId) : '?'} ${i.direction ?? ''} · ${i.createdAt.toISOString().slice(0, 10)}${i.session ? ` · ${i.session}` : ''}`,
    })),
  };
}
