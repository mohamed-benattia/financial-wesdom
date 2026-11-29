import 'server-only';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { getDb } from '../db';
import type { ServiceContext } from '../services/context';
import { SESSION_COOKIE, SESSION_COOKIE_MAX_AGE_S } from './cookies';
import { type SessionUser, needsSetup, validateSession } from './service';

/**
 * Data Access Layer: the ONLY way pages, Server Actions and route handlers obtain the
 * user. Every data loader and every action calls requireUser()/actionContext() — the
 * proxy's cookie check is only an optimistic redirect, never a security boundary.
 */
export const getSession = cache(async () => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return validateSession(await getDb(), token, new Date());
});

/** For pages and layouts: redirects to /login (or setup / second factor) when needed. */
export async function requireUser(): Promise<SessionUser> {
  const session = await getSession();
  if (!session) {
    if (await needsSetup(await getDb())) redirect('/setup');
    redirect('/login');
  }
  if (session.pendingTotp) redirect('/login/two-factor');
  return session.user;
}

/** Service context for an authenticated read in a Server Component. */
export async function readContext(): Promise<ServiceContext> {
  const user = await requireUser();
  return { db: await getDb(), userId: user.id, now: new Date() };
}

export class UnauthorizedError extends Error {
  constructor() {
    super('Not authenticated');
    this.name = 'UnauthorizedError';
  }
}

/** For Server Actions: throws instead of redirecting so forms can show an error. */
export async function actionContext(): Promise<ServiceContext> {
  const session = await getSession();
  if (!session || session.pendingTotp) throw new UnauthorizedError();
  return { db: await getDb(), userId: session.user.id, now: new Date(), requestId: crypto.randomUUID() };
}

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_COOKIE_MAX_AGE_S,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function requestMeta(): Promise<{ ip: string | null; userAgent: string | null }> {
  const h = await headers();
  const forwarded = h.get('x-forwarded-for')?.split(',')[0]?.trim();
  return { ip: forwarded || h.get('x-real-ip') || null, userAgent: h.get('user-agent') };
}
