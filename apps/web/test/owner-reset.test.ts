import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { login, setupOwner } from '@/server/auth/service';
import { createDb } from '@/server/db/client';
import { runMigrations } from '@/server/db/migrate';
import { auditLog, sessions, users } from '@/server/db/schema';

const dir = mkdtempSync(path.join(tmpdir(), 'fcc-reset-'));
const url = `pglite://${dir}`;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const runCli = (input: string, env: Record<string, string>) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'src/server/auth/reset-cli.ts'], { input, env: { ...process.env, DATABASE_URL: url, ...env }, encoding: 'utf8', cwd: process.cwd() });

describe('owner access recovery CLI', () => {
  it('replaces the password, disables two-factor and signs out every session', async () => {
    let h = createDb(url);
    await runMigrations(h);
    const ctx = { db: h.db, userId: null, now: new Date() };
    await setupOwner(ctx, { email: 'me@example.com', password: 'the old passphrase 1' });
    await h.db.update(users).set({ totpEnabled: true, totpSecretEnc: 'x' });
    await login(ctx, { email: 'me@example.com', password: 'the old passphrase 1' }).catch(() => null); // creates a pending session
    await h.close(); // PGlite has a single writer: release it for the CLI

    expect(runCli('short', { OWNER_EMAIL: 'me@example.com' }).status).toBe(1);
    expect(runCli('a new long passphrase', { OWNER_EMAIL: 'nobody@example.com' }).stderr).toMatch(/No owner/);
    const ok = runCli('a new long passphrase\n', { OWNER_EMAIL: 'Me@Example.com' });
    expect(ok.status, ok.stderr).toBe(0);

    h = createDb(url);
    const [u] = await h.db.select().from(users);
    expect([u!.totpEnabled, u!.totpSecretEnc]).toEqual([false, null]);
    expect(await h.db.select().from(sessions).where(eq(sessions.userId, u!.id))).toHaveLength(0);
    expect((await h.db.select().from(auditLog)).some((a) => (a.after as { event?: string } | null)?.event === 'ACCESS_RECOVERY_CLI')).toBe(true);
    const ctx2 = { db: h.db, userId: null, now: new Date() };
    await expect(login(ctx2, { email: 'me@example.com', password: 'the old passphrase 1' })).rejects.toThrow();
    await expect(login(ctx2, { email: 'me@example.com', password: 'a new long passphrase' })).resolves.toMatchObject({ pendingTotp: false });
    await h.close();
  }, 120_000);
});
