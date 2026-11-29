import { type Dec, ZERO } from './decimal';
import { type Quality, type QualityIssue, type Valued, atLeast, mergeQuality } from './quality';

/**
 * Sum of Valued parts.
 *  - all parts known        → exact sum, worst quality of the parts;
 *  - some parts MISSING     → sum of the known parts, flagged ESTIMATED ("partial"), with the
 *                             missing parts' reasons listed — the total is never silently complete;
 *  - every part MISSING     → MISSING.
 */
export function sumValued(parts: Iterable<Valued<Dec>>, label = 'total'): Valued<Dec> {
  let total = ZERO;
  let known = 0;
  let unknown = 0;
  const qualities: Quality[] = [];
  const missingIssues: QualityIssue[] = [];
  for (const p of parts) {
    if (p.value === null) {
      unknown++;
      missingIssues.push(...p.quality.issues);
    } else {
      known++;
      total = total.plus(p.value);
      qualities.push(p.quality);
    }
  }
  if (known === 0 && unknown > 0) {
    return { value: null, quality: { status: 'MISSING', issues: missingIssues } };
  }
  let quality = mergeQuality(...qualities);
  if (unknown > 0) {
    quality = atLeast(
      {
        status: quality.status,
        issues: [
          ...quality.issues,
          {
            code: 'PARTIAL_TOTAL',
            status: 'ESTIMATED',
            message: `${label} excludes ${unknown} component(s) that could not be valued.`,
            context: { excluded: unknown },
          },
          ...missingIssues.map((i) => ({ ...i, status: 'ESTIMATED' as const })),
        ],
      },
      'ESTIMATED',
    );
  }
  return { value: total, quality };
}

/** Apply a function to a Valued value, preserving quality. */
export function mapValued<A, B>(v: Valued<A>, fn: (a: A) => B): Valued<B> {
  return v.value === null ? { value: null, quality: v.quality } : { value: fn(v.value), quality: v.quality };
}

/** Combine two Valued values with a function; MISSING if either is missing. */
export function combineValued<A, B, C>(a: Valued<A>, b: Valued<B>, fn: (a: A, b: B) => C): Valued<C> {
  const quality = mergeQuality(a.quality, b.quality);
  if (a.value === null || b.value === null) return { value: null, quality: { ...quality, status: 'MISSING' } };
  return { value: fn(a.value, b.value), quality };
}

/**
 * Strict sum: MISSING as soon as ONE part is missing. Used for a single account's value,
 * where showing a partial figure (e.g. the cash of a fully invested PEA without prices)
 * would be misleading.
 */
export function strictSumValued(parts: Iterable<Valued<Dec>>, label = 'total'): Valued<Dec> {
  let total = ZERO;
  let anyMissing = false;
  const qualities: Quality[] = [];
  for (const p of parts) {
    qualities.push(p.quality);
    if (p.value === null) anyMissing = true;
    else total = total.plus(p.value);
  }
  const q = mergeQuality(...qualities);
  if (anyMissing) {
    return {
      value: null,
      quality: { status: 'MISSING', issues: q.issues.length ? q.issues : [{ code: 'COMPONENT_MISSING', status: 'MISSING', message: `${label}: a component could not be valued` }] },
    };
  }
  return { value: total, quality: q };
}

/** Keep the reasons but cap the status at ESTIMATED (for values that exist but rely on incomplete inputs). */
export function asEstimated(quality: Quality): Quality {
  if (quality.status === 'OK') return quality;
  return {
    status: quality.status === 'MISSING' ? 'ESTIMATED' : quality.status,
    issues: quality.issues.map((i) => (i.status === 'MISSING' ? { ...i, status: 'ESTIMATED' as const } : i)),
  };
}
