/**
 * Owner access recovery (forgotten password or lost two-factor device). Runs on a machine that
 * can reach the database — whoever can run it already has full database access, so it adds no
 * new way in. The new password is read from standard input (never from arguments or history):
 *
 *   read -s NEW_PASSWORD && printf '%s' "$NEW_PASSWORD" | \
 *     DATABASE_URL=postgres://… OWNER_EMAIL=you@example.com pnpm --silent --filter @fcc/web owner:reset
 *
 * Effects: password replaced, two-factor disabled (enable it again in Settings), every session
 * signed out, audit entry written. No financial data is touched.
 */
import { eq } from 'drizzle-orm';
import { createDb } from '../db/client';
import { auditLog, sessions, users } from '../db/schema';
import { hashPassword } from './crypto';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

const email = process.env.OWNER_EMAIL?.trim().toLowerCase();
const handle = createDb();
try {
  if (!email) throw new Error('Set OWNER_EMAIL');
  if (process.stdin.isTTY) throw new Error('Pipe the new password on standard input (see the comment at the top of this file)');
  const password = await readStdin();
  if (password.length < 12 || password.length > 200) throw new Error('The password must be 12 to 200 characters long');
  const [user] = await handle.db.select().from(users).where(eq(users.email, email));
  if (!user) throw new Error('No owner with this email');
  const now = new Date();
  await handle.db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash: await hashPassword(password), totpEnabled: false, totpSecretEnc: null, totpLastCounter: null, updatedAt: now }).where(eq(users.id, user.id));
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    await tx.insert(auditLog).values({ userId: user.id, entity: 'user', entityId: user.id, action: 'SECURITY', before: null, after: { event: 'ACCESS_RECOVERY_CLI', totpDisabled: true }, context: null, at: now });
  });
  console.log('✓ Password replaced, two-factor disabled, all sessions signed out. Sign in and re-enable two-factor in Settings.');
} catch (error) {
  console.error('✗', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await handle.close();
}
