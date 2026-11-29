import { randomBytes } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '@/server/auth/crypto';
import {
  SESSION_TTL_MS,
  beginTotpEnrollment,
  changePassword,
  completeTotp,
  confirmTotpEnrollment,
  login,
  logout,
  needsSetup,
  setupOwner,
  validateSession,
} from '@/server/auth/service';
import type { DbHandle } from '@/server/db/client';
import type { ServiceContext } from '@/server/services/context';
import { testDb } from './support/db';

let h: DbHandle;
const at = (iso: string): ServiceContext => ({ db: h.db, userId: null, now: new Date(iso) });
const PASSWORD = 'correct horse battery staple';

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  h = await testDb({ starter: false });
});
afterAll(async () => {
  await h?.close();
});
afterEach(() => {
  delete process.env.SETUP_TOKEN;
  (process.env as Record<string, string>).NODE_ENV = 'test';
});

describe('password hashing', () => {
  it('verifies the right password only, with a self-describing scrypt format', async () => {
    const hash = await hashPassword('s3cret-pass-phrase');
    expect(hash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(await verifyPassword('s3cret-pass-phrase', hash)).toBe(true);
    expect(await verifyPassword('s3cret-pass-phrasE', hash)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});

describe('owner setup', () => {
  it('in production, refuses without SETUP_TOKEN and checks it when set', async () => {
    (process.env as Record<string, string>).NODE_ENV = 'production';
    await expect(setupOwner(at('2026-11-14T10:00:00Z'), { email: 'me@example.com', password: PASSWORD })).rejects.toThrow(/SETUP_TOKEN/);
    process.env.SETUP_TOKEN = 'the-token-from-env';
    await expect(setupOwner(at('2026-11-14T10:00:00Z'), { email: 'me@example.com', password: PASSWORD, setupToken: 'wrong' })).rejects.toThrow(/Invalid setup token/);
    expect(await needsSetup(h.db)).toBe(true);
  });

  it('rejects weak passwords, creates exactly one owner', async () => {
    await expect(setupOwner(at('2026-11-14T10:00:00Z'), { email: 'me@example.com', password: 'short' })).rejects.toThrow(/highlighted/);
    const user = await setupOwner(at('2026-11-14T10:00:00Z'), { email: 'Me@Example.com', password: PASSWORD, name: 'Owner' });
    expect(user.email).toBe('me@example.com');
    expect(await needsSetup(h.db)).toBe(false);
    await expect(setupOwner(at('2026-11-14T10:01:00Z'), { email: 'attacker@example.com', password: PASSWORD })).rejects.toThrow(/already exists/);
  });
});

describe('login and sessions', () => {
  it('logs in with valid credentials and validates the session', async () => {
    const s = await login(at('2026-11-14T11:00:00Z'), { email: 'me@example.com', password: PASSWORD, ip: '10.0.0.1' });
    expect(s.pendingTotp).toBe(false);
    const v = await validateSession(h.db, s.token, new Date('2026-11-14T11:05:00Z'));
    expect(v?.user.email).toBe('me@example.com');
    expect(await validateSession(h.db, `${s.token}x`, new Date('2026-11-14T11:05:00Z'))).toBeNull();
  });

  it('uses one generic error for unknown email and wrong password', async () => {
    await expect(login(at('2026-11-14T11:00:00Z'), { email: 'nobody@example.com', password: PASSWORD, ip: '10.0.0.2' })).rejects.toThrow('Invalid email or password');
    await expect(login(at('2026-11-14T11:00:00Z'), { email: 'me@example.com', password: 'wrong password!!', ip: '10.0.0.2' })).rejects.toThrow('Invalid email or password');
  });

  it('locks an account after repeated failures (even with the right password)', async () => {
    for (let i = 0; i < 5; i++) {
      await expect(login(at('2026-11-14T12:00:00Z'), { email: 'me@example.com', password: `wrong-${i}-xxxxxxxx`, ip: `10.1.0.${i}` })).rejects.toThrow();
    }
    await expect(login(at('2026-11-14T12:01:00Z'), { email: 'me@example.com', password: PASSWORD, ip: '10.1.0.9' })).rejects.toThrow(/Too many/);
    // the 15-minute window passes
    const s = await login(at('2026-11-14T12:30:00Z'), { email: 'me@example.com', password: PASSWORD, ip: '10.1.0.9' });
    expect(s.token).toBeTruthy();
  });

  it('expires sessions and renews them past half-life', async () => {
    const s = await login(at('2026-11-14T13:00:00Z'), { email: 'me@example.com', password: PASSWORD, ip: '10.0.0.3' });
    const later = new Date(new Date('2026-11-14T13:00:00Z').getTime() + SESSION_TTL_MS * 0.6);
    const v = await validateSession(h.db, s.token, later);
    expect(v?.renewedUntil).not.toBeNull();
    const muchLater = new Date(later.getTime() + SESSION_TTL_MS + 1000);
    expect(await validateSession(h.db, s.token, muchLater)).toBeNull();
  });

  it('logout revokes the session', async () => {
    const s = await login(at('2026-11-14T14:00:00Z'), { email: 'me@example.com', password: PASSWORD, ip: '10.0.0.4' });
    await logout(at('2026-11-14T14:01:00Z'), s.token);
    expect(await validateSession(h.db, s.token, new Date('2026-11-14T14:02:00Z'))).toBeNull();
  });
});

describe('two-factor authentication (TOTP)', () => {
  it('enrols, requires the code at login, and rejects a replayed code', async () => {
    const s = await login(at('2026-11-14T15:00:00Z'), { email: 'me@example.com', password: PASSWORD, ip: '10.0.0.5' });
    const user = (await validateSession(h.db, s.token, new Date('2026-11-14T15:00:01Z')))!.user;
    const ctx: ServiceContext = { ...at('2026-11-14T15:00:00Z'), userId: user.id };
    const enrol = await beginTotpEnrollment(ctx, user.id);
    expect(enrol.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enrol.secret), period: 30, digits: 6, algorithm: 'SHA1' });
    await expect(confirmTotpEnrollment(ctx, user.id, '000000')).rejects.toThrow(/Invalid code/);
    await confirmTotpEnrollment(ctx, user.id, totp.generate({ timestamp: ctx.now.getTime() }));

    const t1 = new Date('2026-11-14T16:00:00Z');
    const pending = await login({ db: h.db, userId: null, now: t1 }, { email: 'me@example.com', password: PASSWORD, ip: '10.0.0.6' });
    expect(pending.pendingTotp).toBe(true);
    const v = await validateSession(h.db, pending.token, t1);
    expect(v?.pendingTotp).toBe(true);

    const code = totp.generate({ timestamp: t1.getTime() });
    const full = await completeTotp({ db: h.db, userId: null, now: t1 }, pending.token, code);
    expect(full.pendingTotp).toBe(false);
    expect(await validateSession(h.db, pending.token, t1)).toBeNull(); // pending session consumed

    // Same code again (replay) must fail even within its validity window
    const pending2 = await login({ db: h.db, userId: null, now: t1 }, { email: 'me@example.com', password: PASSWORD, ip: '10.0.0.6' });
    await expect(completeTotp({ db: h.db, userId: null, now: t1 }, pending2.token, code)).rejects.toThrow(/Invalid code/);
  });
});

describe('password change', () => {
  it('requires the current password', async () => {
    const [u] = await h.db.query.users.findMany();
    const ctx: ServiceContext = { ...at('2026-11-14T17:00:00Z'), userId: u!.id };
    await expect(changePassword(ctx, u!.id, 'not-it-at-all', 'a brand new passphrase')).rejects.toThrow(/incorrect/);
    await changePassword(ctx, u!.id, PASSWORD, 'a brand new passphrase');
    expect(await verifyPassword('a brand new passphrase', (await h.db.query.users.findMany())[0]!.passwordHash)).toBe(true);
  });
});
