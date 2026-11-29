'use server';
import { redirect } from 'next/navigation';
import { clearSessionCookie, getSession, requestMeta, setSessionCookie } from '@/server/auth/dal';
import { completeTotp, login, logout, setupOwner } from '@/server/auth/service';
import { cookies } from 'next/headers';
import { SESSION_COOKIE } from '@/server/auth/cookies';
import { getDb } from '@/server/db';
import { type ActionState, runAction } from '@/server/actions';

function safeNext(value: FormDataEntryValue | null): string {
  const v = typeof value === 'string' ? value : '';
  return v.startsWith('/') && !v.startsWith('//') ? v : '/';
}

export async function loginAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let target = '/';
  const state = await runAction(async () => {
    const meta = await requestMeta();
    const session = await login({ db: await getDb(), userId: null, now: new Date() }, { email: String(form.get('email') ?? ''), password: String(form.get('password') ?? ''), ...meta });
    await setSessionCookie(session.token);
    target = session.pendingTotp ? `/login/two-factor?next=${encodeURIComponent(safeNext(form.get('next')))}` : safeNext(form.get('next'));
  });
  if (state.ok) redirect(target);
  return state;
}

export async function twoFactorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let target = '/';
  const state = await runAction(async () => {
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? '';
    const session = await completeTotp({ db: await getDb(), userId: null, now: new Date() }, token, String(form.get('code') ?? ''), await requestMeta());
    await setSessionCookie(session.token);
    target = safeNext(form.get('next'));
  });
  if (state.ok) redirect(target);
  return state;
}

export async function setupAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    if (form.get('password') !== form.get('confirm')) return { ok: false, error: 'Passwords do not match', fields: { confirm: 'Does not match' } };
    const db = await getDb();
    await setupOwner({ db, userId: null, now: new Date() }, {
      email: form.get('email'),
      name: form.get('name') || undefined,
      password: form.get('password'),
      setupToken: form.get('setupToken') || undefined,
    });
    const session = await login({ db, userId: null, now: new Date() }, { email: String(form.get('email')), password: String(form.get('password')), ...(await requestMeta()) });
    await setSessionCookie(session.token);
  });
  if (state.ok) redirect('/settings?welcome=1');
  return state;
}

export async function logoutAction(): Promise<void> {
  const session = await getSession();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (token) await logout({ db: await getDb(), userId: session?.user.id ?? null, now: new Date() }, token);
  await clearSessionCookie();
  redirect('/login');
}
