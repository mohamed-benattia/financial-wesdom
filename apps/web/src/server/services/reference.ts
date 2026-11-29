import { eq, isNotNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { categories, settings } from '../db/schema';
import { DEFAULT_SETTINGS } from '../db/seed';
import { ServiceError, type ServiceContext, audit } from './context';

export interface AppSettings {
  baseCurrency: string;
  timeZone: string;
  locale: string;
  ledgerStartDate: string | null;
  trading: { breakEvenAmount: string; overtradingThreshold: number; revengeWindowMinutes: number };
  staleness: { priceDays: number; cryptoPriceDays: number; fundPriceDays: number; fxDays: number; snapshotDays: number };
}

export async function getSettings(db: DbOrTx): Promise<AppSettings> {
  const rows = await db.select().from(settings);
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const merged = { ...DEFAULT_SETTINGS, ledgerStartDate: null, ...stored } as Record<string, unknown>;
  return {
    baseCurrency: String(merged.baseCurrency),
    timeZone: String(merged.timeZone),
    locale: String(merged.locale),
    ledgerStartDate: (merged.ledgerStartDate as string | null) ?? null,
    trading: { ...(DEFAULT_SETTINGS.trading as AppSettings['trading']), ...((stored.trading as object) ?? {}) },
    staleness: { ...(DEFAULT_SETTINGS.staleness as AppSettings['staleness']), ...((stored.staleness as object) ?? {}) },
  };
}

export async function setSetting(ctx: ServiceContext, key: keyof AppSettings, value: unknown): Promise<void> {
  const before = (await ctx.db.select().from(settings).where(eq(settings.key, key)))[0]?.value ?? null;
  await ctx.db
    .insert(settings)
    .values({ key, value: value as object, updatedAt: ctx.now })
    .onConflictDoUpdate({ target: settings.key, set: { value: value as object, updatedAt: ctx.now } });
  await audit(ctx, 'setting', key, 'UPDATE', before, value);
}

export type SystemCategoryKey =
  | 'OPENING'
  | 'EXTERNAL'
  | 'TRADING_PNL'
  | 'TRADING_COMMISSION'
  | 'TRADING_SWAP'
  | 'BONUS'
  | 'ADJUSTMENT'
  | 'FX'
  | 'DIVIDENDS'
  | 'INTEREST'
  | 'REWARDS'
  | 'INVESTMENT_FEES'
  | 'WITHHOLDING_TAX'
  | 'EMPLOYER_CONTRIBUTION';

/** Ids of system categories by key. */
export async function systemCategories(db: DbOrTx): Promise<Record<SystemCategoryKey, string>> {
  const rows = await db.select({ id: categories.id, key: categories.systemKey }).from(categories).where(isNotNull(categories.systemKey));
  const out = Object.fromEntries(rows.map((r) => [r.key, r.id])) as Record<SystemCategoryKey, string>;
  for (const k of ['OPENING', 'EXTERNAL', 'TRADING_PNL', 'TRADING_COMMISSION', 'TRADING_SWAP', 'BONUS', 'ADJUSTMENT'] as const) {
    if (!out[k]) throw new ServiceError('SYSTEM_CATEGORY_MISSING', `System category ${k} is missing: run the seed`);
  }
  return out;
}
