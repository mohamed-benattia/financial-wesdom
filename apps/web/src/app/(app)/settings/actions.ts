'use server';
import { isLocalDate } from '@fcc/engine';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE } from '@/server/auth/cookies';
import { actionContext } from '@/server/auth/dal';
import { beginTotpEnrollment, changePassword, confirmTotpEnrollment, disableTotp, logoutEverywhere } from '@/server/auth/service';
import { type ActionState, runAction } from '@/server/actions';
import { ServiceError } from '@/server/services/context';
import { archiveCategory, createCategory, createTag, moveCategory, renameCategory, updateTag } from '@/server/services/categories';
import { setSetting } from '@/server/services/reference';

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function saveGeneralSettingsAction(input: { baseCurrency: string; timeZone: string; locale: string; ledgerStartDate: string }): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    const fields: Record<string, string> = {};
    if (!/^[A-Z]{3}$/.test(input.baseCurrency)) fields.baseCurrency = 'ISO currency code, e.g. EUR';
    if (!validTimeZone(input.timeZone)) fields.timeZone = 'Unknown time zone (e.g. Europe/Paris)';
    try {
      new Intl.NumberFormat(input.locale);
    } catch {
      fields.locale = 'Unknown locale (e.g. fr-FR)';
    }
    if (input.ledgerStartDate && !isLocalDate(input.ledgerStartDate)) fields.ledgerStartDate = 'Invalid date';
    if (Object.keys(fields).length) throw new ServiceError('VALIDATION', 'Please check the highlighted fields', { fields });
    await setSetting(ctx, 'baseCurrency', input.baseCurrency);
    await setSetting(ctx, 'timeZone', input.timeZone);
    await setSetting(ctx, 'locale', input.locale);
    await setSetting(ctx, 'ledgerStartDate', input.ledgerStartDate || null);
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Settings saved' };
  });
}

export async function changePasswordAction(input: { current: string; next: string; confirm: string }): Promise<ActionState> {
  return runAction(async () => {
    if (input.next !== input.confirm) return { ok: false, error: 'Passwords do not match', fields: { confirm: 'Does not match' } };
    const ctx = await actionContext();
    await changePassword(ctx, ctx.userId!, input.current, input.next);
    return { ok: true, message: 'Password changed' };
  });
}

export async function beginTotpAction(): Promise<ActionState & { secret?: string; qr?: string }> {
  try {
    const ctx = await actionContext();
    const r = await beginTotpEnrollment(ctx, ctx.userId!);
    return { ok: true, secret: r.secret, qr: r.qrDataUrl };
  } catch (e) {
    const { toActionState } = await import('@/server/actions');
    return toActionState(e);
  }
}

export async function confirmTotpAction(code: string): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    await confirmTotpEnrollment(ctx, ctx.userId!, code);
    revalidatePath('/settings');
    return { ok: true, message: 'Two-factor authentication enabled' };
  });
}

export async function disableTotpAction(password: string): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    await disableTotp(ctx, ctx.userId!, password);
    revalidatePath('/settings');
    return { ok: true, message: 'Two-factor authentication disabled' };
  });
}

export async function logoutEverywhereAction(): Promise<void> {
  const ctx = await actionContext();
  await logoutEverywhere(ctx, ctx.userId!);
  (await cookies()).delete(SESSION_COOKIE);
  redirect('/login');
}

export async function categoryAction(op: { kind: 'create'; name: string; nature?: string; parentId?: string | null } | { kind: 'rename'; id: string; name: string } | { kind: 'move'; id: string; parentId: string | null } | { kind: 'archive'; id: string; archived: boolean }): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    if (op.kind === 'create') await createCategory(ctx, { name: op.name, nature: op.nature, parentId: op.parentId ?? null });
    else if (op.kind === 'rename') await renameCategory(ctx, op.id, op.name);
    else if (op.kind === 'move') await moveCategory(ctx, op.id, op.parentId);
    else await archiveCategory(ctx, op.id, op.archived);
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Categories updated' };
  });
}

export async function tagAction(op: { kind: 'create'; name: string; tagKind: string; color?: string } | { kind: 'update'; id: string; name?: string; isActive?: boolean }): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await actionContext();
    if (op.kind === 'create') await createTag(ctx, { name: op.name, kind: op.tagKind, ...(op.color ? { color: op.color } : {}) });
    else await updateTag(ctx, op.id, { ...(op.name ? { name: op.name } : {}), ...(op.isActive !== undefined ? { isActive: op.isActive } : {}) });
    revalidatePath('/', 'layout');
    return { ok: true, message: 'Tags updated' };
  });
}
