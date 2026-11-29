import { and, eq, gte, lt, sql } from 'drizzle-orm';
import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { DbOrTx } from '../db/client';
import { loginAttempts, sessions, settings, users } from '../db/schema';
import { seedStarterContent } from '../db/seed';
import { type ServiceContext, ServiceError, audit, inTransaction } from '../services/context';
import { parseInput } from '../validation';
import { decryptSecret, dummyPasswordHash, encryptSecret, hashPassword, randomToken, safeEqual, sha256Hex, verifyPassword } from './crypto';

export const SESSION_TTL_MS = Number(process.env.SESSION_TTL_DAYS ?? 14) * 86_400_000;
/** A session waiting for its second factor must complete it quickly. */
const PENDING_TOTP_TTL_MS = 10 * 60_000;
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES_PER_EMAIL = 5;
const MAX_FAILURES_PER_IP = 20;
const TOTP_PERIOD = 30;

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  totpEnabled: boolean;
}

export interface IssuedSession {
  token: string;
  expiresAt: Date;
  pendingTotp: boolean;
}

const passwordSchema = z.string().min(12, 'Use at least 12 characters').max(200);
const setupSchema = z.object({
  email: z.email().transform((e) => e.toLowerCase()),
  name: z.string().trim().max(80).optional(),
  password: passwordSchema,
  setupToken: z.string().optional(),
});

export async function needsSetup(db: DbOrTx): Promise<boolean> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(users);
  return (row?.n ?? 0) === 0;
}

/**
 * Create the owner account. Possible only while no user exists, and — in production —
 * only with the SETUP_TOKEN from the environment, so nobody who finds a fresh deployment
 * first can claim it.
 */
export async function setupOwner(ctx: ServiceContext, raw: unknown): Promise<SessionUser> {
  const input = parseInput(setupSchema, raw);
  const expected = process.env.SETUP_TOKEN;
  if (expected) {
    if (!input.setupToken || !safeEqual(input.setupToken, expected)) {
      throw new ServiceError('SETUP_TOKEN_INVALID', 'Invalid setup token', { status: 403, fields: { setupToken: 'Invalid token' } });
    }
  } else if (process.env.NODE_ENV === 'production') {
    throw new ServiceError('SETUP_TOKEN_REQUIRED', 'Set SETUP_TOKEN in the environment before creating the owner account', { status: 403 });
  }
  return inTransaction(ctx, async (c) => {
    // Atomic claim: only one setup can ever succeed, even with concurrent requests.
    const claimed = await c.db
      .insert(settings)
      .values({ key: 'ownerCreatedAt', value: c.now.toISOString() })
      .onConflictDoNothing({ target: settings.key })
      .returning();
    if (claimed.length === 0 || !(await needsSetup(c.db))) {
      throw new ServiceError('ALREADY_SET_UP', 'The owner account already exists', { status: 409 });
    }
    const [user] = await c.db
      .insert(users)
      .values({ email: input.email, name: input.name ?? null, passwordHash: await hashPassword(input.password), createdAt: c.now, updatedAt: c.now })
      .returning();
    await audit({ ...c, userId: user!.id }, 'user', user!.id, 'CREATE', null, { email: user!.email });
    await seedStarterContent(c.db);
    return { id: user!.id, email: user!.email, name: user!.name, totpEnabled: false };
  });
}

async function recentFailures(db: DbOrTx, key: string, now: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.key, key), eq(loginAttempts.success, false), gte(loginAttempts.at, new Date(now.getTime() - WINDOW_MS))));
  return row?.n ?? 0;
}

async function createSession(ctx: ServiceContext, userId: string, pendingTotp: boolean, meta: { ip?: string | null; userAgent?: string | null }): Promise<IssuedSession> {
  const token = randomToken();
  const expiresAt = new Date(ctx.now.getTime() + (pendingTotp ? PENDING_TOTP_TTL_MS : SESSION_TTL_MS));
  await ctx.db.insert(sessions).values({
    id: sha256Hex(token),
    userId,
    createdAt: ctx.now,
    lastSeenAt: ctx.now,
    expiresAt,
    pendingTotp,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 300) ?? null,
  });
  return { token, expiresAt, pendingTotp };
}

const GENERIC_LOGIN_ERROR = 'Invalid email or password';

export async function login(
  ctx: ServiceContext,
  input: { email: string; password: string; ip?: string | null; userAgent?: string | null },
): Promise<IssuedSession> {
  const email = String(input.email ?? '').trim().toLowerCase();
  const ipKey = `ip:${input.ip ?? 'unknown'}`;
  const emailKey = `email:${email}`;
  if ((await recentFailures(ctx.db, emailKey, ctx.now)) >= MAX_FAILURES_PER_EMAIL || (await recentFailures(ctx.db, ipKey, ctx.now)) >= MAX_FAILURES_PER_IP) {
    throw new ServiceError('RATE_LIMITED', 'Too many failed attempts. Try again in 15 minutes.', { status: 429 });
  }
  const [user] = await ctx.db.select().from(users).where(eq(users.email, email));
  // Always run a full hash comparison so response time does not reveal whether the email exists.
  const ok = await verifyPassword(String(input.password ?? ''), user?.passwordHash ?? (await dummyPasswordHash()));
  await ctx.db.insert(loginAttempts).values([
    { key: emailKey, at: ctx.now, success: !!user && ok },
    { key: ipKey, at: ctx.now, success: !!user && ok },
  ]);
  if (!user || !ok) throw new ServiceError('INVALID_CREDENTIALS', GENERIC_LOGIN_ERROR, { status: 401 });

  const session = await createSession(ctx, user.id, user.totpEnabled, input);
  if (!user.totpEnabled) {
    await ctx.db.update(users).set({ lastLoginAt: ctx.now }).where(eq(users.id, user.id));
    await audit({ ...ctx, userId: user.id }, 'user', user.id, 'LOGIN', null, { ip: input.ip ?? null });
  }
  return session;
}

function totpFor(secretBase32: string, label: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({ issuer: 'Financial Command Center', label, algorithm: 'SHA1', digits: 6, period: TOTP_PERIOD, secret: OTPAuth.Secret.fromBase32(secretBase32) });
}

/** Second step of login: exchange a pending session + TOTP code for a full session. */
export async function completeTotp(ctx: ServiceContext, token: string, code: string, meta: { ip?: string | null; userAgent?: string | null } = {}): Promise<IssuedSession> {
  const hash = sha256Hex(token);
  const [row] = await ctx.db.select().from(sessions).innerJoin(users, eq(users.id, sessions.userId)).where(eq(sessions.id, hash));
  if (!row || !row.sessions.pendingTotp || row.sessions.expiresAt <= ctx.now || !row.users.totpSecretEnc) {
    throw new ServiceError('SESSION_EXPIRED', 'Your sign-in expired, please start again', { status: 401 });
  }
  const key = `totp:${row.users.id}`;
  if ((await recentFailures(ctx.db, key, ctx.now)) >= MAX_FAILURES_PER_EMAIL) {
    throw new ServiceError('RATE_LIMITED', 'Too many failed codes. Try again in 15 minutes.', { status: 429 });
  }
  const totp = totpFor(decryptSecret(row.users.totpSecretEnc), row.users.email);
  const delta = totp.validate({ token: code.replace(/\s/g, ''), timestamp: ctx.now.getTime(), window: 1, afterCounter: row.users.totpLastCounter ?? null });
  if (delta === null) {
    await ctx.db.insert(loginAttempts).values({ key, at: ctx.now, success: false });
    throw new ServiceError('INVALID_CODE', 'Invalid code', { status: 401 });
  }
  const counter = Math.floor(ctx.now.getTime() / 1000 / TOTP_PERIOD) + delta;
  await ctx.db.update(users).set({ totpLastCounter: counter, lastLoginAt: ctx.now }).where(eq(users.id, row.users.id));
  await ctx.db.delete(sessions).where(eq(sessions.id, hash));
  await audit({ ...ctx, userId: row.users.id }, 'user', row.users.id, 'LOGIN', null, { ip: meta.ip ?? null, totp: true });
  return createSession(ctx, row.users.id, false, meta);
}

export interface ValidatedSession {
  user: SessionUser;
  pendingTotp: boolean;
  /** Set when the expiry was extended (the cookie should be re-issued). */
  renewedUntil: Date | null;
}

/** Validate a session token; extends the session when it is past half of its lifetime. */
export async function validateSession(db: DbOrTx, token: string | undefined | null, now: Date): Promise<ValidatedSession | null> {
  if (!token) return null;
  const hash = sha256Hex(token);
  const [row] = await db.select().from(sessions).innerJoin(users, eq(users.id, sessions.userId)).where(eq(sessions.id, hash));
  if (!row) return null;
  if (row.sessions.expiresAt <= now) {
    await db.delete(sessions).where(eq(sessions.id, hash));
    return null;
  }
  let renewedUntil: Date | null = null;
  if (!row.sessions.pendingTotp) {
    const remaining = row.sessions.expiresAt.getTime() - now.getTime();
    const updates: Partial<typeof sessions.$inferInsert> = {};
    if (remaining < SESSION_TTL_MS / 2) {
      renewedUntil = new Date(now.getTime() + SESSION_TTL_MS);
      updates.expiresAt = renewedUntil;
    }
    if (now.getTime() - row.sessions.lastSeenAt.getTime() > 5 * 60_000) updates.lastSeenAt = now;
    if (Object.keys(updates).length) await db.update(sessions).set(updates).where(eq(sessions.id, hash));
  }
  return {
    user: { id: row.users.id, email: row.users.email, name: row.users.name, totpEnabled: row.users.totpEnabled },
    pendingTotp: row.sessions.pendingTotp,
    renewedUntil,
  };
}

export async function logout(ctx: ServiceContext, token: string): Promise<void> {
  await ctx.db.delete(sessions).where(eq(sessions.id, sha256Hex(token)));
  if (ctx.userId) await audit(ctx, 'user', ctx.userId, 'LOGOUT', null, null);
}

export async function logoutEverywhere(ctx: ServiceContext, userId: string): Promise<void> {
  await ctx.db.delete(sessions).where(eq(sessions.userId, userId));
  await audit(ctx, 'user', userId, 'SECURITY', null, { action: 'logout_all_sessions' });
}

export async function changePassword(ctx: ServiceContext, userId: string, current: string, next: string): Promise<void> {
  const nextPassword = parseInput(passwordSchema, next);
  const [user] = await ctx.db.select().from(users).where(eq(users.id, userId));
  if (!user || !(await verifyPassword(current, user.passwordHash))) {
    throw new ServiceError('INVALID_CREDENTIALS', 'Current password is incorrect', { status: 401, fields: { current: 'Incorrect' } });
  }
  await ctx.db.update(users).set({ passwordHash: await hashPassword(nextPassword), updatedAt: ctx.now }).where(eq(users.id, userId));
  await audit(ctx, 'user', userId, 'SECURITY', null, { action: 'password_changed' });
}

/** Start TOTP enrolment: returns the secret (to type manually) and a QR code. Not active until confirmed. */
export async function beginTotpEnrollment(ctx: ServiceContext, userId: string): Promise<{ secret: string; uri: string; qrDataUrl: string }> {
  const [user] = await ctx.db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new ServiceError('NOT_FOUND', 'User not found', { status: 404 });
  if (user.totpEnabled) throw new ServiceError('TOTP_ALREADY_ENABLED', 'Two-factor authentication is already enabled');
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  await ctx.db.update(users).set({ totpSecretEnc: encryptSecret(secret), updatedAt: ctx.now }).where(eq(users.id, userId));
  const uri = totpFor(secret, user.email).toString();
  return { secret, uri, qrDataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
}

export async function confirmTotpEnrollment(ctx: ServiceContext, userId: string, code: string): Promise<void> {
  const [user] = await ctx.db.select().from(users).where(eq(users.id, userId));
  if (!user?.totpSecretEnc || user.totpEnabled) throw new ServiceError('NO_ENROLLMENT', 'Start the enrolment first');
  const delta = totpFor(decryptSecret(user.totpSecretEnc), user.email).validate({ token: code.replace(/\s/g, ''), timestamp: ctx.now.getTime(), window: 1 });
  if (delta === null) throw new ServiceError('INVALID_CODE', 'Invalid code', { fields: { code: 'Invalid code' } });
  const counter = Math.floor(ctx.now.getTime() / 1000 / TOTP_PERIOD) + delta;
  await ctx.db.update(users).set({ totpEnabled: true, totpLastCounter: counter, updatedAt: ctx.now }).where(eq(users.id, userId));
  await audit(ctx, 'user', userId, 'SECURITY', null, { action: 'totp_enabled' });
}

export async function disableTotp(ctx: ServiceContext, userId: string, password: string): Promise<void> {
  const [user] = await ctx.db.select().from(users).where(eq(users.id, userId));
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    throw new ServiceError('INVALID_CREDENTIALS', 'Password is incorrect', { status: 401, fields: { password: 'Incorrect' } });
  }
  await ctx.db.update(users).set({ totpEnabled: false, totpSecretEnc: null, totpLastCounter: null, updatedAt: ctx.now }).where(eq(users.id, userId));
  await audit(ctx, 'user', userId, 'SECURITY', null, { action: 'totp_disabled' });
}

/** Housekeeping: drop expired sessions and old login attempts. */
export async function purgeAuthData(db: DbOrTx, now: Date): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  await db.delete(loginAttempts).where(lt(loginAttempts.at, new Date(now.getTime() - 30 * 86_400_000)));
}
