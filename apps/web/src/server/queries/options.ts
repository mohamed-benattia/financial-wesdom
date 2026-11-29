import 'server-only';
import { asc, isNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { accounts, categories } from '../db/schema';

export interface EntryOptions {
  accounts: Array<{ id: string; name: string; currency: string; type: string; isTrading: boolean; hasCredit: boolean; valuationMode: string }>;
  categories: Array<{ id: string; name: string; nature: string; parentId: string | null; systemKey: string | null }>;
}

/** Lists needed by entry forms (small; loaded once per layout render). */
export async function loadEntryOptions(db: DbOrTx): Promise<EntryOptions> {
  const [accs, cats] = await Promise.all([
    db
      .select({ id: accounts.id, name: accounts.name, currency: accounts.currency, type: accounts.type, isTrading: accounts.isTrading, hasCredit: accounts.hasCredit, valuationMode: accounts.valuationMode })
      .from(accounts)
      .where(isNull(accounts.archivedAt))
      .orderBy(asc(accounts.sortOrder), asc(accounts.name)),
    db
      .select({ id: categories.id, name: categories.name, nature: categories.nature, parentId: categories.parentId, systemKey: categories.systemKey })
      .from(categories)
      .where(isNull(categories.archivedAt))
      .orderBy(asc(categories.sortOrder), asc(categories.name)),
  ]);
  return { accounts: accs, categories: cats };
}
