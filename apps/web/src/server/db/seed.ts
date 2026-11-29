import { sql } from 'drizzle-orm';
import type { DbOrTx } from './client';
import { categories, instruments, settings, tags } from './schema';
import type { NatureValue } from './schema';

/**
 * System categories are referenced by the accounting code through `systemKey`.
 * Their names can be edited; their nature cannot (it defines how history is read).
 */
export const SYSTEM_CATEGORIES: Array<{ key: string; name: string; nature: NatureValue }> = [
  { key: 'OPENING', name: 'Opening balances', nature: 'OPENING' },
  { key: 'EXTERNAL', name: 'Untracked accounts (transfers in/out)', nature: 'EXTERNAL_TRANSFER' },
  { key: 'TRADING_PNL', name: 'Trading P&L', nature: 'TRADING_PNL' },
  { key: 'TRADING_COMMISSION', name: 'Trading commissions', nature: 'TRADING_COMMISSION' },
  { key: 'TRADING_SWAP', name: 'Swaps / overnight fees', nature: 'TRADING_SWAP' },
  { key: 'BONUS', name: 'Broker bonus', nature: 'BONUS' },
  { key: 'ADJUSTMENT', name: 'Reconciliation adjustments', nature: 'ADJUSTMENT' },
  { key: 'FX', name: 'Currency conversion', nature: 'FX' },
  { key: 'DIVIDENDS', name: 'Dividends', nature: 'INVESTMENT_INCOME' },
  { key: 'INTEREST', name: 'Interest', nature: 'INVESTMENT_INCOME' },
  { key: 'REWARDS', name: 'Staking & rewards', nature: 'INVESTMENT_INCOME' },
  { key: 'INVESTMENT_FEES', name: 'Investment fees', nature: 'INVESTMENT_COST' },
  { key: 'WITHHOLDING_TAX', name: 'Withholding tax', nature: 'INVESTMENT_COST' },
  { key: 'EMPLOYER_CONTRIBUTION', name: 'Abondement / employer contribution', nature: 'EMPLOYER_CONTRIBUTION' },
];

/** Editable starter categories (French labels match the original workbook for clean imports). */
export const STARTER_CATEGORIES: Array<{ name: string; nature: NatureValue; children?: string[] }> = [
  { name: 'Salaire', nature: 'INCOME' },
  { name: 'Airbnb', nature: 'INCOME' },
  { name: 'Autres revenus', nature: 'INCOME' },
  { name: 'Logement', nature: 'EXPENSE', children: ['Loyer', 'Électricité', 'Gaz', 'Internet', 'Assurance habitation'] },
  { name: 'Courses', nature: 'EXPENSE' },
  { name: 'Restaurants & loisirs', nature: 'EXPENSE' },
  { name: 'Transport', nature: 'EXPENSE' },
  { name: 'Sport', nature: 'EXPENSE' },
  { name: 'Abonnements', nature: 'EXPENSE' },
  { name: 'Frais bancaires', nature: 'EXPENSE' },
  { name: 'Airbnb – frais', nature: 'EXPENSE' },
  { name: 'Voyages', nature: 'EXPENSE' },
  { name: 'Mariage', nature: 'EXPENSE' },
  { name: 'Santé', nature: 'EXPENSE' },
  { name: 'Cadeaux', nature: 'EXPENSE' },
  { name: 'Autres', nature: 'EXPENSE' },
  { name: 'Impôts', nature: 'TAX' },
];

export const DEFAULT_TAGS: Array<{ name: string; kind: string; color: string; description: string }> = [
  { name: 'Revenge trading', kind: 'BEHAVIOR', color: '#dc2626', description: 'Entered to win back a loss' },
  { name: 'FOMO', kind: 'BEHAVIOR', color: '#ea580c', description: 'Entered out of fear of missing the move' },
  { name: 'Early exit', kind: 'BEHAVIOR', color: '#d97706', description: 'Closed a winner before the plan said so' },
  { name: 'Poor entry', kind: 'BEHAVIOR', color: '#ca8a04', description: 'Entry did not match the setup' },
  { name: 'Overtrading', kind: 'BEHAVIOR', color: '#b91c1c', description: 'Trade beyond the daily plan' },
  { name: 'Emotional trading', kind: 'BEHAVIOR', color: '#9f1239', description: 'Decision driven by emotion' },
  { name: 'Moved stop loss', kind: 'BEHAVIOR', color: '#7c2d12', description: 'Stop moved away from the plan' },
  { name: 'Good execution', kind: 'BEHAVIOR', color: '#16a34a', description: 'Executed as planned' },
  { name: 'Followed the plan', kind: 'BEHAVIOR', color: '#15803d', description: 'Respected entry, stop and target' },
];

export const DEFAULT_INSTRUMENTS: Array<{ symbol: string; name: string; assetClass: string; quoteCurrency: string; contractSize: string | null; notes: string }> = [
  { symbol: 'XAUUSD', name: 'Gold / US Dollar', assetClass: 'METAL', quoteCurrency: 'USD', contractSize: '100', notes: 'Standard lot = 100 oz — verify with your broker' },
  { symbol: 'BTCUSD', name: 'Bitcoin / US Dollar', assetClass: 'CRYPTO', quoteCurrency: 'USD', contractSize: null, notes: 'Contract size varies by broker' },
  { symbol: 'NAS100', name: 'Nasdaq 100', assetClass: 'INDEX', quoteCurrency: 'USD', contractSize: null, notes: 'Contract size varies by broker' },
  { symbol: 'EURUSD', name: 'Euro / US Dollar', assetClass: 'FX', quoteCurrency: 'USD', contractSize: '100000', notes: 'Standard lot = 100,000 EUR' },
  { symbol: 'USOUSD', name: 'WTI Crude Oil', assetClass: 'ENERGY', quoteCurrency: 'USD', contractSize: null, notes: 'Contract size varies by broker' },
];

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  baseCurrency: 'EUR',
  timeZone: 'Europe/Paris',
  locale: 'fr-FR',
  trading: { breakEvenAmount: '1', overtradingThreshold: 3, revengeWindowMinutes: 30 },
  staleness: { priceDays: 7, cryptoPriceDays: 2, fundPriceDays: 10, fxDays: 7, snapshotDays: 31 },
};

/** Idempotent: safe to run at every start-up and after every migration. */
export async function seedSystemData(db: DbOrTx): Promise<void> {
  for (const c of SYSTEM_CATEGORIES) {
    await db
      .insert(categories)
      .values({ name: c.name, nature: c.nature, systemKey: c.key })
      .onConflictDoNothing({ target: categories.systemKey });
  }
  // Settings without a default (e.g. ledgerStartDate) are simply absent until you set them.
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    if (value === null || value === undefined) continue;
    await db.insert(settings).values({ key, value }).onConflictDoNothing({ target: settings.key });
  }
}

/** Starter content created once, when the owner account is set up. Fully editable afterwards. */
export async function seedStarterContent(db: DbOrTx): Promise<void> {
  const existing = await db.select({ n: sql<number>`count(*)::int` }).from(categories).where(sql`system_key IS NULL`);
  if ((existing[0]?.n ?? 0) === 0) {
    let order = 0;
    for (const c of STARTER_CATEGORIES) {
      const [parent] = await db.insert(categories).values({ name: c.name, nature: c.nature, sortOrder: order++ }).returning({ id: categories.id });
      for (const child of c.children ?? []) {
        await db.insert(categories).values({ name: child, nature: c.nature, parentId: parent!.id, sortOrder: order++ });
      }
    }
  }
  let order = 0;
  for (const t of DEFAULT_TAGS) {
    await db.insert(tags).values({ ...t, sortOrder: order++ }).onConflictDoNothing({ target: tags.name });
  }
  for (const i of DEFAULT_INSTRUMENTS) {
    await db.insert(instruments).values(i).onConflictDoNothing({ target: instruments.symbol });
  }
}
