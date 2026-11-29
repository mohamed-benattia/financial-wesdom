import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../db/client';
import { categories, tags } from '../db/schema';
import { parseInput } from '../validation';
import { type ServiceContext, ServiceError, audit, inTransaction, notFound } from './context';

/** Natures you can create yourself; the others are reserved for system categories. */
export const USER_NATURES = ['INCOME', 'EXPENSE', 'TAX', 'EMPLOYER_CONTRIBUTION', 'INVESTMENT_INCOME', 'INVESTMENT_COST'] as const;

const createSchema = z.object({
  name: z.string().trim().min(1).max(60),
  nature: z.enum(USER_NATURES).optional(),
  parentId: z.uuid().nullable().optional(),
});

export async function createCategory(ctx: ServiceContext, raw: unknown): Promise<string> {
  const input = parseInput(createSchema, raw);
  return inTransaction(ctx, async (c) => {
    let nature = input.nature;
    if (input.parentId) {
      const [parent] = await c.db.select().from(categories).where(eq(categories.id, input.parentId));
      if (!parent) throw notFound('Parent category');
      if (parent.systemKey) throw new ServiceError('SYSTEM_CATEGORY', 'System categories cannot have sub-categories');
      nature = parent.nature as (typeof USER_NATURES)[number]; // children always share their parent's nature
    }
    if (!nature) throw new ServiceError('VALIDATION', 'Choose what kind of category this is', { fields: { nature: 'Required' } });
    const dup = await c.db
      .select({ id: categories.id })
      .from(categories)
      .where(and(sql`lower(${categories.name}) = lower(${input.name})`, input.parentId ? eq(categories.parentId, input.parentId) : isNull(categories.parentId), isNull(categories.archivedAt)));
    if (dup.length) throw new ServiceError('DUPLICATE', 'A category with this name already exists here', { fields: { name: 'Already exists' } });
    const [row] = await c.db.insert(categories).values({ name: input.name, nature, parentId: input.parentId ?? null, createdAt: c.now, updatedAt: c.now }).returning();
    await audit(c, 'category', row!.id, 'CREATE', null, row);
    return row!.id;
  });
}

export async function renameCategory(ctx: ServiceContext, id: string, name: string): Promise<void> {
  const clean = parseInput(z.string().trim().min(1).max(60), name);
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(categories).where(eq(categories.id, id));
    if (!before) throw notFound('Category');
    await c.db.update(categories).set({ name: clean, updatedAt: c.now }).where(eq(categories.id, id));
    await audit(c, 'category', id, 'UPDATE', { name: before.name }, { name: clean });
  });
}

/** Move under another parent (or to the top level). Cycles are rejected. */
export async function moveCategory(ctx: ServiceContext, id: string, parentId: string | null): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const all = await c.db.select().from(categories);
    const byId = new Map(all.map((x) => [x.id, x]));
    const cat = byId.get(id);
    if (!cat) throw notFound('Category');
    if (cat.systemKey) throw new ServiceError('SYSTEM_CATEGORY', 'System categories cannot be moved');
    if (parentId) {
      const parent = byId.get(parentId);
      if (!parent) throw notFound('Parent category');
      if (parent.nature !== cat.nature) throw new ServiceError('NATURE_MISMATCH', 'A sub-category must be of the same kind as its parent');
      for (let p: typeof parent | undefined = parent; p; p = p.parentId ? byId.get(p.parentId) : undefined) {
        if (p.id === id) throw new ServiceError('CYCLE', 'A category cannot be moved under itself');
      }
    }
    await c.db.update(categories).set({ parentId, updatedAt: c.now }).where(eq(categories.id, id));
    await audit(c, 'category', id, 'UPDATE', { parentId: cat.parentId }, { parentId });
  });
}

/** Archive (hide from pickers). History keeps the category; system categories are protected. */
export async function archiveCategory(ctx: ServiceContext, id: string, archived = true): Promise<void> {
  await inTransaction(ctx, async (c) => {
    const [cat] = await c.db.select().from(categories).where(eq(categories.id, id));
    if (!cat) throw notFound('Category');
    if (cat.systemKey) throw new ServiceError('SYSTEM_CATEGORY', 'System categories cannot be archived');
    await c.db.update(categories).set({ archivedAt: archived ? c.now : null, updatedAt: c.now }).where(eq(categories.id, id));
    await audit(c, 'category', id, archived ? 'ARCHIVE' : 'RESTORE', null, null);
  });
}

export async function listCategories(db: DbOrTx) {
  return db.select().from(categories).orderBy(asc(categories.sortOrder), asc(categories.name));
}

// ---------------------------------------------------------------------------
// Tags (trading behaviour & general)
// ---------------------------------------------------------------------------

const tagSchema = z.object({
  name: z.string().trim().min(1).max(40),
  kind: z.enum(['BEHAVIOR', 'SETUP', 'GENERAL']).default('BEHAVIOR'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  description: z.string().trim().max(200).optional(),
});

export async function createTag(ctx: ServiceContext, raw: unknown): Promise<string> {
  const input = parseInput(tagSchema, raw);
  return inTransaction(ctx, async (c) => {
    const dup = await c.db.select({ id: tags.id }).from(tags).where(sql`lower(${tags.name}) = lower(${input.name})`);
    if (dup.length) throw new ServiceError('DUPLICATE', 'This tag already exists', { fields: { name: 'Already exists' } });
    const [row] = await c.db.insert(tags).values({ ...input, createdAt: c.now }).returning();
    await audit(c, 'tag', row!.id, 'CREATE', null, row);
    return row!.id;
  });
}

export async function updateTag(ctx: ServiceContext, id: string, raw: unknown): Promise<void> {
  const input = parseInput(tagSchema.partial().extend({ isActive: z.boolean().optional() }), raw);
  await inTransaction(ctx, async (c) => {
    const [before] = await c.db.select().from(tags).where(eq(tags.id, id));
    if (!before) throw notFound('Tag');
    if (input.name) {
      const dup = await c.db.select({ id: tags.id }).from(tags).where(and(sql`lower(${tags.name}) = lower(${input.name})`, ne(tags.id, id)));
      if (dup.length) throw new ServiceError('DUPLICATE', 'This tag already exists', { fields: { name: 'Already exists' } });
    }
    await c.db.update(tags).set(input).where(eq(tags.id, id));
    await audit(c, 'tag', id, 'UPDATE', before, input);
  });
}

export async function listTags(db: DbOrTx) {
  return db.select().from(tags).orderBy(asc(tags.sortOrder), asc(tags.name));
}
