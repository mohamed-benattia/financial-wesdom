import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      // 'server-only' throws outside the React Server environment; tests run in plain Node.
      'server-only': path.resolve(import.meta.dirname, 'test/support/server-only-stub.ts'),
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    env: { TZ: 'UTC' },
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // PGlite instances are memory-heavy: one file at a time keeps CI machines happy.
    fileParallelism: false,
  },
});
