import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Day bucketing must never depend on the machine's timezone.
    env: { TZ: 'UTC' },
  },
});
