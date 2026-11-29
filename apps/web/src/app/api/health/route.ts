import { sql } from 'drizzle-orm';
import { getDb } from '@/server/db';

/** Liveness + database connectivity (no data exposed). */
export async function GET() {
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    return Response.json({ status: 'ok' });
  } catch {
    return Response.json({ status: 'error' }, { status: 503 });
  }
}
