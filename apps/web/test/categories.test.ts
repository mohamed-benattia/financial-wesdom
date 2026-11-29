import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@/server/db/client';
import { categories } from '@/server/db/schema';
import { archiveCategory, createCategory, moveCategory, renameCategory } from '@/server/services/categories';
import type { ServiceContext } from '@/server/services/context';
import { testDb } from './support/db';

let h: DbHandle;
let ctx: ServiceContext;
beforeAll(async () => {
  h = await testDb();
  ctx = { db: h.db, userId: null, now: new Date('2026-11-14T12:00:00Z') };
});
afterAll(async () => {
  await h?.close();
});

const byName = async (name: string) => (await h.db.select().from(categories).where(eq(categories.name, name)))[0]!;

describe('category management', () => {
  it('children inherit the parent nature; duplicates are rejected', async () => {
    const logement = await byName('Logement');
    const id = await createCategory(ctx, { name: 'Taxe foncière', nature: 'INCOME', parentId: logement.id });
    expect((await h.db.select().from(categories).where(eq(categories.id, id)))[0]!.nature).toBe('EXPENSE');
    await expect(createCategory(ctx, { name: 'taxe foncière', parentId: logement.id })).rejects.toThrow(/already exists/);
  });

  it('rejects cycles and nature mismatches when moving', async () => {
    const logement = await byName('Logement');
    const loyer = await byName('Loyer');
    await expect(moveCategory(ctx, logement.id, loyer.id)).rejects.toThrow(/under itself/);
    const salaire = await byName('Salaire');
    await expect(moveCategory(ctx, loyer.id, salaire.id)).rejects.toThrow(/same kind/);
  });

  it('protects system categories', async () => {
    const bonus = await byName('Broker bonus');
    await expect(archiveCategory(ctx, bonus.id)).rejects.toThrow(/System categories/);
    await expect(createCategory(ctx, { name: 'X', parentId: bonus.id })).rejects.toThrow(/System categories/);
    await renameCategory(ctx, bonus.id, 'Bonus broker');
    expect((await byName('Bonus broker')).systemKey).toBe('BONUS');
  });
});
