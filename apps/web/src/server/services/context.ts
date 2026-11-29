import type { DbOrTx } from '../db/client';
import { auditLog } from '../db/schema';

/** Who is acting, on which database handle, at what time. Passed to every service call. */
export interface ServiceContext {
  db: DbOrTx;
  userId: string | null;
  now: Date;
  requestId?: string;
}

export class ServiceError extends Error {
  readonly code: string;
  readonly status: number;
  readonly fields: Record<string, string> | undefined;

  constructor(code: string, message: string, options: { status?: number; fields?: Record<string, string> } = {}) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
    this.status = options.status ?? 400;
    this.fields = options.fields;
  }
}

export const notFound = (what: string) => new ServiceError('NOT_FOUND', `${what} not found`, { status: 404 });

/** Run `fn` inside a database transaction (re-uses the current one if already inside). */
export async function inTransaction<T>(ctx: ServiceContext, fn: (ctx: ServiceContext) => Promise<T>): Promise<T> {
  const db = ctx.db as { transaction?: unknown; rollback?: unknown };
  if (typeof db.rollback === 'function') return fn(ctx); // already a transaction
  return (ctx.db as { transaction: <R>(f: (tx: DbOrTx) => Promise<R>) => Promise<R> }).transaction((tx) => fn({ ...ctx, db: tx }));
}

/** JSON-safe representation (Dates → ISO, Decimals → strings) for audit snapshots. */
export function auditable(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_k, v: unknown) => {
      if (v instanceof Date) return v.toISOString();
      if (v && typeof v === 'object' && 'toFixed' in v && 'd' in v && 'e' in v) return (v as { toFixed: () => string }).toFixed();
      return v;
    }),
  );
}

export async function audit(
  ctx: ServiceContext,
  entity: string,
  entityId: string,
  action: 'CREATE' | 'UPDATE' | 'DELETE' | 'RESTORE' | 'ARCHIVE' | 'IMPORT' | 'LOGIN' | 'LOGOUT' | 'SECURITY',
  before: unknown,
  after: unknown,
  context?: Record<string, unknown>,
): Promise<void> {
  await ctx.db.insert(auditLog).values({
    userId: ctx.userId,
    entity,
    entityId,
    action,
    before: before === undefined || before === null ? null : auditable(before),
    after: after === undefined || after === null ? null : auditable(after),
    context: context ? auditable({ ...context, requestId: ctx.requestId }) : ctx.requestId ? { requestId: ctx.requestId } : null,
    at: ctx.now,
  });
}
