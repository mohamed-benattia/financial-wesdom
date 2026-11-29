import { type DbHandle, createDb } from '@/server/db/client';
import { runMigrations } from '@/server/db/migrate';
import { seedStarterContent, seedSystemData } from '@/server/db/seed';

/** Fresh in-memory PostgreSQL (PGlite) with migrations + seed applied. */
export async function testDb(options: { starter?: boolean } = {}): Promise<DbHandle> {
  const handle = createDb('pglite://memory');
  await runMigrations(handle);
  await seedSystemData(handle.db);
  if (options.starter ?? true) await seedStarterContent(handle.db);
  return handle;
}

/** Assert a DB operation fails with a message matching `pattern` anywhere in the error/cause chain. */
export async function expectDbError(operation: Promise<unknown>, pattern: RegExp): Promise<void> {
  try {
    await operation;
  } catch (error) {
    const messages: string[] = [];
    for (let e: unknown = error; e; e = (e as { cause?: unknown }).cause) messages.push(String((e as Error).message ?? e));
    if (messages.some((m) => pattern.test(m))) return;
    throw new Error(`Expected error matching ${pattern} but got: ${messages.join(' <- ')}`);
  }
  throw new Error(`Expected error matching ${pattern} but the operation succeeded`);
}
