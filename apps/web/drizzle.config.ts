import { defineConfig } from 'drizzle-kit';

// Migrations are generated from the schema and committed (apps/web/drizzle).
// `pnpm db:generate` needs no database connection.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/server/db/schema.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
});
