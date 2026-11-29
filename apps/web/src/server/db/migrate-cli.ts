/**
 * Apply pending migrations and system data, then exit. Used by deploy pipelines:
 *   DATABASE_URL=postgres://… pnpm --filter @fcc/web db:migrate
 * Idempotent: running it twice changes nothing.
 */
import { createDb } from './client';
import { migrationsFolder, runMigrations } from './migrate';
import { seedSystemData } from './seed';

const handle = createDb();
try {
  await runMigrations(handle);
  await seedSystemData(handle.db);
  console.log(`✓ Database up to date (${handle.kind}, migrations from ${migrationsFolder()})`);
} catch (error) {
  console.error('✗ Migration failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await handle.close();
}
