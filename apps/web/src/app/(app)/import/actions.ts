'use server';
import { revalidatePath } from 'next/cache';
import { actionContext } from '@/server/auth/dal';
import { type ActionState, runAction, toActionState } from '@/server/actions';
import { type HoldingsAnalysis, type HoldingsImportOptions, analyzeHoldingsCsv, commitHoldingsCsv } from '@/server/importers/holdings-csv';
import { type TradeImportOptions, type TradesAnalysis, analyzeTradesCsv, commitTradesCsv } from '@/server/importers/trades-csv';
import { type WorkbookAnalysis, analyzeWorkbook } from '@/server/importers/workbook';
import { type WorkbookImportOptions, commitWorkbook, rollbackImport, suggestMappings } from '@/server/importers/workbook-commit';
import { ServiceError } from '@/server/services/context';

const MAX_BYTES = 10 * 1024 * 1024;

async function readFile(form: FormData, extensions = /\.xlsx$/i, what = 'Only .xlsx workbooks are supported'): Promise<{ bytes: Uint8Array; name: string }> {
  const file = form.get('file');
  if (!(file instanceof File)) throw new ServiceError('VALIDATION', 'Choose a file');
  if (file.size > MAX_BYTES) throw new ServiceError('VALIDATION', 'File too large (10 MB max)');
  if (!extensions.test(file.name)) throw new ServiceError('VALIDATION', what);
  return { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name };
}

const CSV = /\.(csv|txt|tsv)$/i;

function tradeOptions(form: FormData): Partial<TradeImportOptions> & { accountId: string; timeZone: string } {
  const raw = JSON.parse(String(form.get('options') ?? '{}')) as Partial<TradeImportOptions>;
  if (!raw.accountId) throw new ServiceError('VALIDATION', 'Choose the trading account');
  if (!raw.timeZone) throw new ServiceError('VALIDATION', 'Choose the time zone of the file');
  return raw as Partial<TradeImportOptions> & { accountId: string; timeZone: string };
}

export async function analyzeTradesAction(form: FormData): Promise<ActionState & { analysis?: TradesAnalysis }> {
  try {
    const ctx = await actionContext();
    const { bytes, name } = await readFile(form, CSV, 'Choose a .csv export of your trade history');
    return { ok: true, analysis: await analyzeTradesCsv(ctx.db, bytes, name, tradeOptions(form)) };
  } catch (e) {
    return toActionState(e);
  }
}

export async function commitTradesAction(form: FormData): Promise<ActionState & { created?: number; duplicates?: number; instrumentsCreated?: string[] }> {
  try {
    const ctx = await actionContext();
    const { bytes, name } = await readFile(form, CSV, 'Choose a .csv export of your trade history');
    const o = tradeOptions(form);
    if (!o.mapping || !o.decimalSeparator || !o.dateOrder) throw new ServiceError('VALIDATION', 'Preview the file first');
    const r = await commitTradesCsv(ctx, bytes, name, o as TradeImportOptions);
    revalidatePath('/', 'layout');
    return { ok: true, message: `${r.created} trade(s) imported`, created: r.created, duplicates: r.duplicates, instrumentsCreated: r.instrumentsCreated };
  } catch (e) {
    return toActionState(e);
  }
}

function holdingsOptions(form: FormData): Partial<HoldingsImportOptions> & { accountId: string; timeZone: string } {
  const raw = JSON.parse(String(form.get('options') ?? '{}')) as Partial<HoldingsImportOptions>;
  if (!raw.accountId) throw new ServiceError('VALIDATION', 'Choose the account');
  if (!raw.timeZone) throw new ServiceError('VALIDATION', 'Choose the time zone of the file');
  return raw as Partial<HoldingsImportOptions> & { accountId: string; timeZone: string };
}

export async function analyzeHoldingsAction(form: FormData): Promise<ActionState & { analysis?: HoldingsAnalysis }> {
  try {
    const ctx = await actionContext();
    const { bytes, name } = await readFile(form, CSV, 'Choose a .csv export of your buys and sells');
    return { ok: true, analysis: await analyzeHoldingsCsv(ctx.db, bytes, name, holdingsOptions(form)) };
  } catch (e) {
    return toActionState(e);
  }
}

export async function commitHoldingsAction(form: FormData): Promise<ActionState & { created?: number; duplicates?: number; assetsCreated?: string[]; fxFetched?: string[]; fxWarning?: string | null }> {
  try {
    const ctx = await actionContext();
    const { bytes, name } = await readFile(form, CSV, 'Choose a .csv export of your buys and sells');
    const o = holdingsOptions(form);
    if (!o.mapping || !o.decimalSeparator || !o.dateOrder) throw new ServiceError('VALIDATION', 'Preview the file first');
    const r = await commitHoldingsCsv(ctx, bytes, name, o as HoldingsImportOptions);
    revalidatePath('/', 'layout');
    return { ok: true, message: `${r.created} buy/sell(s) imported`, created: r.created, duplicates: r.duplicates, assetsCreated: r.assetsCreated, fxFetched: r.fxFetched, fxWarning: r.fxWarning };
  } catch (e) {
    return toActionState(e);
  }
}

export async function analyzeWorkbookAction(form: FormData): Promise<ActionState & { analysis?: WorkbookAnalysis; suggestions?: { categories: Record<string, string>; accounts: Record<string, string> } }> {
  try {
    const ctx = await actionContext();
    const { bytes, name } = await readFile(form);
    const analysis = await analyzeWorkbook(bytes, name);
    return { ok: true, analysis, suggestions: await suggestMappings(ctx.db, analysis) };
  } catch (e) {
    return toActionState(e);
  }
}

export async function commitWorkbookAction(form: FormData): Promise<ActionState & { counts?: Record<string, number>; skipped?: string[] }> {
  try {
    const ctx = await actionContext();
    const { bytes, name } = await readFile(form);
    const options = JSON.parse(String(form.get('options') ?? '{}')) as WorkbookImportOptions;
    const r = await commitWorkbook(ctx, bytes, name, options);
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Import complete', counts: r.counts, skipped: r.skipped };
  } catch (e) {
    return toActionState(e);
  }
}

export async function rollbackImportAction(batchId: string): Promise<ActionState> {
  return runAction(async () => {
    await rollbackImport(await actionContext(), batchId);
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Import rolled back' };
  });
}
