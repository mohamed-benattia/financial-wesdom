'use server';
import { instantFromZoned, localDateOf } from '@fcc/engine';
import { revalidatePath } from 'next/cache';
import { actionContext } from '@/server/auth/dal';
import { type ActionState, runAction } from '@/server/actions';
import { updateCryptoPrices } from '@/server/market-data/coingecko';
import { importEcbRates } from '@/server/market-data/ecb';
import { audit } from '@/server/services/context';
import { type InvestmentOperationInput, createAsset, recordInvestmentOperation, setPrice } from '@/server/services/investments';
import { getSettings } from '@/server/services/reference';

export async function saveInvestmentOperationAction(input: InvestmentOperationInput): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    const { timeZone } = await getSettings(ctx.db);
    const at = String(input.occurredAt);
    const occurredAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at)
      ? instantFromZoned(at.slice(0, 10), { hour: Number(at.slice(11, 13)), minute: Number(at.slice(14, 16)) }, timeZone).toISOString()
      : at;
    await recordInvestmentOperation(ctx, { ...input, occurredAt } as InvestmentOperationInput);
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Recorded' };
  });
}

export async function createAssetAction(input: Record<string, unknown>): Promise<ActionState> {
  return runAction(async () => {
    const id = await createAsset(await actionContext(), input);
    revalidatePath('/investments');
    return { ok: true, id, message: 'Asset added' };
  });
}

export async function setPriceAction(input: { assetId: string; date: string; price: string }): Promise<ActionState> {
  return runAction(async () => {
    await setPrice(await actionContext(), input);
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Price saved' };
  });
}

/** Explicit user action: fetch today's crypto prices from CoinGecko (public coin ids only). */
export async function fetchCryptoPricesAction(): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    const { timeZone } = await getSettings(ctx.db);
    const r = await updateCryptoPrices(ctx.db, localDateOf(ctx.now, timeZone));
    await audit(ctx, 'market_data', 'coingecko', 'IMPORT', null, r);
    revalidatePath('/', 'layout');
    return { ok: true, message: `${r.updated} price(s) updated${r.missing.length ? ` · not found: ${r.missing.join(', ')}` : ''}` };
  });
}

/** Explicit user action: fetch the last 90 days of ECB reference rates. */
export async function fetchFxRatesAction(): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    const n = await importEcbRates(ctx.db);
    await audit(ctx, 'market_data', 'ecb', 'IMPORT', null, { rates: n });
    revalidatePath('/', 'layout');
    return { ok: true, message: `${n} exchange rates imported from the ECB` };
  });
}
