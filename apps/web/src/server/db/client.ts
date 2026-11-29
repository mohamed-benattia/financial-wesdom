import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from 'drizzle-orm/pg-core';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
export type Tx = PgTransaction<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;
/** Anything that can run queries: the database or an open transaction. */
export type DbOrTx = Db | Tx;

export interface DbHandle {
  db: Db;
  kind: 'pglite' | 'postgres';
  close: () => Promise<void>;
}

/**
 * DATABASE_URL selects the backend:
 *  - postgres:// or postgresql://  → PostgreSQL via postgres.js (production: Neon, Supabase, self-hosted)
 *  - pglite://<dir>                 → embedded PGlite persisted in <dir> (local development)
 *  - pglite://memory                → in-memory PGlite (tests)
 *  - unset                          → pglite://.data/pglite
 */
export function createDb(url = process.env.DATABASE_URL ?? 'pglite://.data/pglite'): DbHandle {
  // Serverless hosts (Vercel) have a read-only filesystem: an embedded database would fail
  // on the first request with a confusing error, so refuse to start without a real URL.
  if (!process.env.DATABASE_URL && process.env.NODE_ENV === 'production') {
    throw new Error('DATABASE_URL is not set. Production needs a PostgreSQL URL (e.g. Neon, pooled string with sslmode=require).');
  }
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) {
    const client = postgres(url, {
      // Serverless functions: keep pools tiny; poolers (Neon/PgBouncer) need prepare: false.
      max: Number(process.env.DATABASE_POOL_MAX ?? 5),
      prepare: false,
      idle_timeout: 20,
      connect_timeout: 15,
    });
    const db = drizzlePostgres(client, { schema }) as unknown as Db;
    return { db, kind: 'postgres', close: () => client.end({ timeout: 5 }) };
  }
  if (url.startsWith('pglite://')) {
    const target = url.slice('pglite://'.length);
    if (target !== 'memory') mkdirSync(target, { recursive: true });
    const client = target === 'memory' ? new PGlite() : new PGlite(target);
    const db = drizzlePglite(client, { schema }) as unknown as Db;
    return { db, kind: 'pglite', close: () => client.close() };
  }
  throw new Error('Unsupported DATABASE_URL (expected postgres://, postgresql:// or pglite://)');
}
