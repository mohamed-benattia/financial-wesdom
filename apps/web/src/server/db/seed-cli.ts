/**
 * Create the editable starter content (categories, default tags, common instruments) if absent.
 * The first-run setup already does this; the command exists for databases restored from a dump
 * or created by hand. It never creates accounts, balances or transactions.
 */
import { createDb } from './client';
import { runMigrations } from './migrate';
import { seedStarterContent, seedSystemData } from './seed';

const handle = createDb();
try {
  await runMigrations(handle);
  await seedSystemData(handle.db);
  await seedStarterContent(handle.db);
  console.log(`✓ Starter content present (${handle.kind})`);
} catch (error) {
  console.error('✗ Seed failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await handle.close();
}
