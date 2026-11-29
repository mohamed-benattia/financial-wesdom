import { type Dec, isLocalDate, parseDecimal } from '@fcc/engine';
import { z } from 'zod';
import { ServiceError } from './services/context';

/** Decimal typed by a human: "1 234,56", "1234.56", "-12,5" … → exact Decimal. */
export const decimalInput = z.union([z.string(), z.number()]).transform((v, ctx): Dec => {
  try {
    const d = parseDecimal(String(v));
    if (d === null) {
      ctx.addIssue({ code: 'custom', message: 'A number is required' });
      return z.NEVER;
    }
    return d;
  } catch {
    ctx.addIssue({ code: 'custom', message: `"${String(v)}" is not a valid number` });
    return z.NEVER;
  }
});

export const positiveDecimal = decimalInput.refine((d) => d.greaterThan(0), 'Must be greater than zero');
export const nonNegativeDecimal = decimalInput.refine((d) => !d.lessThan(0), 'Must not be negative');
export const nonZeroDecimal = decimalInput.refine((d) => !d.isZero(), 'Must not be zero');
/** Optional decimal: absent, null or blank → null (never 0). */
export const optionalDecimal = z
  .union([z.string(), z.number(), z.null(), z.undefined()])
  .transform((v) => (v === null || v === undefined || String(v).trim() === '' ? null : v))
  .pipe(z.union([z.null(), decimalInput]))
  .optional();

export const localDate = z.string().refine(isLocalDate, 'Invalid date (YYYY-MM-DD)');
export const monthKey = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Invalid month (YYYY-MM)');
export const currency = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{2,10}$/, 'Invalid currency code'));
export const uuid = z.uuid();
export const optionalText = (max = 2000) =>
  z
    .string()
    .max(max)
    .transform((s) => (s.trim() === '' ? null : s.trim()))
    .nullable()
    .optional();

/** An instant: ISO string (with zone) or Date. */
export const instant = z.union([z.date(), z.string()]).transform((v, ctx) => {
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) {
    ctx.addIssue({ code: 'custom', message: 'Invalid date/time' });
    return z.NEVER;
  }
  return d;
});

/** Parse with a zod schema and convert failures into a ServiceError with field messages. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const fields: Record<string, string> = {};
  for (const issue of r.error.issues) {
    const key = issue.path.join('.') || '_';
    if (!fields[key]) fields[key] = issue.message;
  }
  throw new ServiceError('VALIDATION', 'Please check the highlighted fields', { fields });
}
