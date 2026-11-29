'use server';
import { instantFromZoned } from '@fcc/engine';
import { revalidatePath } from 'next/cache';
import { actionContext } from '@/server/auth/dal';
import { type ActionState, runAction } from '@/server/actions';
import { type AccountCreateInput, archiveAccount, createAccount, updateAccount } from '@/server/services/accounts';
import { getSettings } from '@/server/services/reference';
import { createSnapshot, deleteSnapshot } from '@/server/services/snapshots';

function zoned(value: unknown, timeZone: string): unknown {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    const [date, time] = value.split('T') as [string, string];
    const [h, m] = time.split(':').map(Number);
    return instantFromZoned(date, { hour: h!, minute: m! }, timeZone).toISOString();
  }
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return instantFromZoned(value, { hour: 0, minute: 0 }, timeZone).toISOString();
  return value;
}

export async function saveAccountAction(payload: { id?: string; input: AccountCreateInput & { opening?: { amount: string; at: string } | null } }): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    const { timeZone } = await getSettings(ctx.db);
    const input = { ...payload.input };
    if (input.opening && String(input.opening.amount ?? '').trim() !== '') {
      input.opening = { amount: input.opening.amount, at: zoned(input.opening.at, timeZone) as string };
    } else {
      delete input.opening;
    }
    let id = payload.id;
    if (id) await updateAccount(ctx, id, input);
    else id = (await createAccount(ctx, input)).id;
    revalidatePath('/', 'layout');
    return { ok: true, id, message: payload.id ? 'Account updated' : 'Account created' };
  });
}

export async function archiveAccountAction(id: string, archived: boolean): Promise<ActionState> {
  return runAction(async () => {
    await archiveAccount(await actionContext(), id, archived);
    revalidatePath('/', 'layout');
    return { ok: true, message: archived ? 'Account archived' : 'Account restored' };
  });
}

export async function saveSnapshotAction(input: Record<string, unknown>): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    const { timeZone } = await getSettings(ctx.db);
    await createSnapshot(ctx, { ...input, at: zoned(input.at, timeZone) });
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Statement figures saved' };
  });
}

export async function deleteSnapshotAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    await deleteSnapshot(await actionContext(), id);
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Snapshot removed' };
  });
}
