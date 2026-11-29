/**
 * Data-quality model. Every derived figure that can be affected by missing or
 * approximate inputs carries a Quality. Missing data is NEVER replaced by zero:
 * a MISSING value is `null` and the reason is listed in `issues`.
 *
 *   OK         – computed from complete, current inputs
 *   ESTIMATED  – computed, but relies on an explicit approximation (reason given)
 *   STALE      – computed from inputs older than the freshness threshold
 *   MISSING    – cannot be computed; value is null
 */
export type QualityStatus = 'OK' | 'ESTIMATED' | 'STALE' | 'MISSING';

const RANK: Record<QualityStatus, number> = { OK: 0, ESTIMATED: 1, STALE: 2, MISSING: 3 };

export interface QualityIssue {
  /** Stable machine-readable code, e.g. 'PRICE_MISSING', 'FX_STALE'. */
  code: string;
  /** Status implied by this issue. */
  status: QualityStatus;
  /** Human-readable explanation. */
  message: string;
  context?: Record<string, string | number | boolean | null>;
}

export interface Quality {
  status: QualityStatus;
  issues: QualityIssue[];
}

export interface Valued<T> {
  /** null if and only if quality.status === 'MISSING'. */
  value: T | null;
  quality: Quality;
}

export const OK: Quality = Object.freeze({ status: 'OK', issues: Object.freeze([]) as unknown as QualityIssue[] }) as Quality;

export function worstStatus(...statuses: QualityStatus[]): QualityStatus {
  let worst: QualityStatus = 'OK';
  for (const s of statuses) if (RANK[s] > RANK[worst]) worst = s;
  return worst;
}

export function qualityIssue(
  code: string,
  status: QualityStatus,
  message: string,
  context?: QualityIssue['context'],
): Quality {
  const issue: QualityIssue = context ? { code, status, message, context } : { code, status, message };
  return { status, issues: [issue] };
}

/** Combine qualities: worst status wins, issues are concatenated and de-duplicated. */
export function mergeQuality(...qualities: Array<Quality | undefined | null>): Quality {
  let status: QualityStatus = 'OK';
  const issues: QualityIssue[] = [];
  const seen = new Set<string>();
  for (const q of qualities) {
    if (!q) continue;
    status = worstStatus(status, q.status);
    for (const i of q.issues) {
      const key = `${i.code}|${i.message}`;
      if (!seen.has(key)) {
        seen.add(key);
        issues.push(i);
      }
    }
  }
  return issues.length === 0 && status === 'OK' ? OK : { status, issues };
}

export function valued<T>(value: T, quality: Quality = OK): Valued<T> {
  return { value, quality };
}

export function missing<T>(code: string, message: string, context?: QualityIssue['context']): Valued<T> {
  return { value: null, quality: qualityIssue(code, 'MISSING', message, context) };
}

/** Downgrade a quality to at least `status` (used when a value is derived from an approximation). */
export function atLeast(quality: Quality, status: QualityStatus): Quality {
  return { status: worstStatus(quality.status, status), issues: quality.issues };
}

export function isUsable<T>(v: Valued<T>): v is { value: T; quality: Quality } {
  return v.value !== null;
}
