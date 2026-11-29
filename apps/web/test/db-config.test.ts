import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '@/server/db/client';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('database configuration', () => {
  it('refuses to fall back to an embedded database in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DATABASE_URL', '');
    expect(() => createDb()).toThrow(/DATABASE_URL is not set/);
  });

  it('accepts an explicit PostgreSQL URL in production (no connection is opened here)', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DATABASE_URL', 'postgres://user:pass@example.invalid/fcc?sslmode=require');
    const handle = createDb();
    expect(handle.kind).toBe('postgres');
    void handle.close();
  });

  it('rejects unknown URL schemes', () => {
    expect(() => createDb('mysql://localhost/fcc')).toThrow(/Unsupported DATABASE_URL/);
  });
});
