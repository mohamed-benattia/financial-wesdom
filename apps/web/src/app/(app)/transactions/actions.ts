'use server';
import { instantFromZoned } from '@fcc/engine';
import { revalidatePath } from 'next/cache';
import { actionContext } from '@/server/auth/dal';
import { type ActionState, runAction } from '@/server/actions';
import { type OperationInput, deleteOperation, recordOperation, restoreOperation, updateOperation } from '@/server/services/ledger';
import { getSettings } from '@/server/services/reference';

/** "2026-11-14T09:30" (wall clock, no zone) → ISO instant in the user's configured time zone. */
async function normalizeTime<T extends { occurredAt?: unknown }>(input: T, timeZone: string): Promise<T> {
  const v = input.occurredAt;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) {
    const [date, time] = v.split('T') as [string, string];
    const [hour, minute, second] = time.split(':').map(Number);
    return { ...input, occurredAt: instantFromZoned(date, { hour: hour!, minute: minute!, second: second ?? 0 }, timeZone).toISOString() };
  }
  return input;
}

export async function saveOperationAction(payload: { id?: string; version?: number; operation: OperationInput }): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    const settings = await getSettings(ctx.db);
    const operation = await normalizeTime(payload.operation, settings.timeZone);
    let id = payload.id;
    if (id) await updateOperation(ctx, id, operation, payload.version);
    else id = await recordOperation(ctx, operation);
    revalidatePath('/', 'layout');
    return { ok: true, id, message: payload.id ? 'Saved' : 'Recorded' };
  });
}

export async function deleteTransactionAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    await deleteOperation(await actionContext(), id);
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Deleted (can be restored)' };
  });
}

export async function restoreTransactionAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    await restoreOperation(await actionContext(), id);
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Restored' };
  });
}
