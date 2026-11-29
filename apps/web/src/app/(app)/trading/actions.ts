'use server';
import { instantFromZoned } from '@fcc/engine';
import { revalidatePath } from 'next/cache';
import { actionContext } from '@/server/auth/dal';
import { type ActionState, runAction } from '@/server/actions';
import { positionForEdit } from '@/server/queries/trading';
import { getSettings } from '@/server/services/reference';
import { type PositionInput, createInstrument, createPosition, deletePosition, updatePosition } from '@/server/services/trading';

function zoned(v: unknown, tz: string): unknown {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) {
    const [date, time] = v.split('T') as [string, string];
    const [h, m, sec] = time.split(':').map(Number);
    return instantFromZoned(date, { hour: h!, minute: m!, second: sec ?? 0 }, tz).toISOString();
  }
  return v;
}

export async function savePositionAction(payload: { id?: string; input: PositionInput }): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    const { timeZone } = await getSettings(ctx.db);
    const input = { ...payload.input, fills: payload.input.fills.map((f) => ({ ...f, at: zoned(f.at, timeZone) as string })) };
    let id = payload.id;
    if (id) await updatePosition(ctx, id, input);
    else id = await createPosition(ctx, input);
    revalidatePath('/', 'layout');
    return { ok: true, id, message: payload.id ? 'Trade updated' : 'Trade recorded' };
  });
}

export async function deletePositionAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    await deletePosition(await actionContext(), id);
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Trade deleted' };
  });
}

export async function createInstrumentAction(input: { symbol: string; quoteCurrency: string; contractSize?: string; assetClass?: string }): Promise<ActionState> {
  return runAction(async () => {
    const id = await createInstrument(await actionContext(), input);
    revalidatePath('/trading');
    return { ok: true, id, message: 'Instrument added' };
  });
}

export async function loadPositionAction(id: string) {
  const ctx = await actionContext();
  const r = await positionForEdit(ctx.db, id);
  if (!r) return null;
  return {
    position: { ...r.position, createdAt: undefined, updatedAt: undefined, deletedAt: undefined },
    fills: r.fills.map((f) => ({ side: f.side, at: f.at.toISOString(), volume: f.volume, price: f.price, pnl: f.pnl, commission: f.commission, swap: f.swap, brokerDealId: f.brokerDealId })),
    idea: r.idea ? { ...r.idea, createdAt: undefined, updatedAt: undefined, deletedAt: undefined } : null,
    ideaTags: r.ideaTags,
  };
}
