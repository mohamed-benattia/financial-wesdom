import { type Dec, ZERO, toPlain } from './decimal';

/**
 * Multi-currency accumulator: one exact Decimal per currency. Amounts in different
 * currencies are never added together implicitly — conversion requires an FX table.
 */
export class MoneyBag {
  private readonly amounts = new Map<string, Dec>();

  static of(entries: Iterable<[string, Dec]>): MoneyBag {
    const bag = new MoneyBag();
    for (const [c, a] of entries) bag.add(c, a);
    return bag;
  }

  add(currency: string, amount: Dec): this {
    this.amounts.set(currency, (this.amounts.get(currency) ?? ZERO).plus(amount));
    return this;
  }

  addBag(other: MoneyBag): this {
    for (const [c, a] of other.entries()) this.add(c, a);
    return this;
  }

  get(currency: string): Dec {
    return this.amounts.get(currency) ?? ZERO;
  }

  has(currency: string): boolean {
    return this.amounts.has(currency);
  }

  /** Currencies with a non-zero amount, sorted. */
  currencies(): string[] {
    return [...this.amounts.entries()]
      .filter(([, a]) => !a.isZero())
      .map(([c]) => c)
      .sort();
  }

  /** Non-zero entries sorted by currency. */
  entries(): Array<[string, Dec]> {
    return this.currencies().map((c) => [c, this.get(c)]);
  }

  isZero(): boolean {
    for (const a of this.amounts.values()) if (!a.isZero()) return false;
    return true;
  }

  negate(): MoneyBag {
    const out = new MoneyBag();
    for (const [c, a] of this.amounts) out.add(c, a.negated());
    return out;
  }

  clone(): MoneyBag {
    const out = new MoneyBag();
    for (const [c, a] of this.amounts) out.add(c, a);
    return out;
  }

  toJSON(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [c, a] of this.entries()) out[c] = toPlain(a);
    return out;
  }
}
