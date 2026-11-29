import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dec } from '../src/core/decimal';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? sourceFiles(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('engine guardrails', () => {
  it('decimal.js sign-bit methods are banned: 0.isPositive() is true and (-0).isNegative() is true', () => {
    expect(dec(0).isPositive()).toBe(true); // documents WHY the rule exists
    const offenders = sourceFiles(join(__dirname, '../src')).filter((f) => /\.is(Positive|Negative|Pos|Neg)\(\)/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('the engine never uses JS floating point to accumulate money (no parseFloat / toNumber in src except XIRR)', () => {
    const offenders = sourceFiles(join(__dirname, '../src'))
      .filter((f) => !f.endsWith('returns.ts'))
      .filter((f) => /parseFloat\(|\.toNumber\(\)/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('the engine has no I/O or framework imports', () => {
    const offenders = sourceFiles(join(__dirname, '../src')).filter((f) =>
      /from ['"](node:|fs|path|react|next|drizzle|pg|postgres)/.test(readFileSync(f, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
