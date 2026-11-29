import 'server-only';
import { type Db, type DbHandle, createDb } from './client';
import { runMigrations } from './migrate';
import { seedSystemData } from './seed';

const globalForDb = globalThis as unknown as { __fccDb?: Promise<DbHandle> };

async function init(): Promise<DbHandle> {
  const handle = createDb();
  // Embedded PGlite (local dev) migrates itself; production Postgres is migrated by the
  // deploy step (`pnpm db:migrate`) unless AUTO_MIGRATE=true.
  if (handle.kind === 'pglite' || process.env.AUTO_MIGRATE === 'true') await runMigrations(handle);
  await seedSystemData(handle.db);
  return handle;
}

/** Process-wide database handle (survives hot reloads in development). */
export async function getDb(): Promise<Db> {
  globalForDb.__fccDb ??= init().catch((error: unknown) => {
    globalForDb.__fccDb = undefined;
    throw error;
  });
  return (await globalForDb.__fccDb).db;
}
