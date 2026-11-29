import { describe, expect, it } from 'vitest';
import { dec, parseDecimal, round, sum, toFixed, toPlain } from '../src/core/decimal';
import {
  addMonthsClamped,
  calendarMonthsBetween,
  diffDays,
  instantFromZoned,
  isLocalDate,
  isoWeekKey,
  localDateOf,
  localHourOf,
  monthEnd,
  monthInstantRange,
  monthRange,
} from '../src/core/dates';
import { MoneyBag } from '../src/core/money-bag';
import { mergeQuality, qualityIssue } from '../src/core/quality';
import { FxTable } from '../src/fx/fx-table';
import { d, expectDec } from './helpers';

describe('decimal', () => {
  it('has no binary floating point error', () => {
    expectDec(dec('0.1').plus(dec('0.2')), '0.3');
    expectDec(sum([d('19.99'), d('0.01'), d('80')]), '100');
  });

  it('keeps 40 significant digits for repeating divisions', () => {
    const third = dec(1).div(3);
    expect(third.toFixed()).toBe('0.3333333333333333333333333333333333333333');
    expectDec(third.times(3), '0.9999999999999999999999999999999999999999');
  });

  it('rounds half away from zero (Excel-compatible)', () => {
    expect(toFixed(d('2.345'), 2)).toBe('2.35');
    expect(toFixed(d('-2.345'), 2)).toBe('-2.35');
    expect(toFixed(d('2.344999'), 2)).toBe('2.34');
    expectDec(round(d('0.125'), 2), '0.13');
  });

  it('serialises without exponent notation', () => {
    expect(toPlain(d('0.00000000000000012'))).toBe('0.00000000000000012');
    expect(toPlain(d('123456789012345678901234567890'))).toBe('123456789012345678901234567890');
    expect(toPlain(d('-0'))).toBe('0');
  });

  it('rejects invalid input', () => {
    expect(() => dec('12,5')).toThrow();
    expect(() => dec('abc')).toThrow();
    expect(() => dec(Number.NaN)).toThrow();
    expect(() => dec(Number.POSITIVE_INFINITY)).toThrow();
  });

  it.each([
    ['1 234,56 €', '1234.56'],
    ['1 234,56', '1234.56'],
    ['1,234.56', '1234.56'],
    ['1.234,56', '1234.56'],
    ['-12,5', '-12.5'],
    ['(12.50)', '-12.5'],
    ['123.45-', '-123.45'],
    ['−7', '-7'],
    ['+3.2%', '3.2'],
    ['1,234,567', '1234567'],
    ['0,99', '0.99'],
    ['805', '805'],
  ])('parseDecimal(%j) = %s', (input, expected) => {
    expectDec(parseDecimal(input), expected);
  });

  it('parseDecimal honours an explicit separator and rejects contradictions', () => {
    expectDec(parseDecimal('1.234', { decimalSeparator: ',' }), '1234');
    expectDec(parseDecimal('1.234', { decimalSeparator: '.' }), '1.234');
    expect(() => parseDecimal('1.234,56', { decimalSeparator: '.' })).toThrow();
    expect(parseDecimal('   ')).toBeNull();
    expect(() => parseDecimal('12abc')).toThrow();
  });
});

describe('dates', () => {
  it('validates calendar dates (31/9 does not exist — workbook issue W11)', () => {
    expect(isLocalDate('2027-09-31')).toBe(false);
    expect(isLocalDate('2027-09-30')).toBe(true);
    expect(isLocalDate('2028-02-29')).toBe(true);
    expect(isLocalDate('2027-02-29')).toBe(false);
  });

  it('clamps month arithmetic to month end', () => {
    expect(addMonthsClamped('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonthsClamped('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonthsClamped('2026-11-30', 3)).toBe('2027-02-28');
    expect(addMonthsClamped('2027-03-31', -1)).toBe('2027-02-28');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
  });

  it('counts months like the workbook', () => {
    expect(calendarMonthsBetween('2026-11-14', '2027-04-01')).toBe(5);
    expect(calendarMonthsBetween('2026-11-14', '2028-06-01')).toBe(19);
    expect(diffDays('2026-11-14', '2027-01-01')).toBe(48);
    expect(monthRange('2026-09', '2027-06')).toHaveLength(10);
  });

  it('buckets instants by the user time zone, not UTC', () => {
    // 23:30 UTC on Nov 14 is 00:30 on Nov 15 in Paris (UTC+1 in winter).
    const instant = new Date('2026-11-14T23:30:00Z');
    expect(localDateOf(instant, 'UTC')).toBe('2026-11-14');
    expect(localDateOf(instant, 'Europe/Paris')).toBe('2026-11-15');
    expect(localHourOf(instant, 'Europe/Paris')).toBe(0);
    // Summer time: UTC+2
    expect(localHourOf(new Date('2026-07-01T22:15:00Z'), 'Europe/Paris')).toBe(0);
  });

  it('converts broker server wall-clock time to instants (incl. DST)', () => {
    // MT5 servers often run on UTC+2 (winter) / UTC+3 (summer), e.g. Europe/Athens.
    expect(instantFromZoned('2026-11-14', { hour: 10, minute: 0 }, 'Europe/Athens').toISOString()).toBe(
      '2026-11-14T08:00:00.000Z',
    );
    expect(instantFromZoned('2026-07-01', { hour: 10, minute: 0 }, 'Europe/Athens').toISOString()).toBe(
      '2026-07-01T07:00:00.000Z',
    );
    expect(instantFromZoned('2026-11-14', { hour: 0, minute: 0 }, 'Europe/Paris').toISOString()).toBe(
      '2026-11-13T23:00:00.000Z',
    );
  });

  it('builds month instant ranges in a zone', () => {
    const r = monthInstantRange('2026-10', 'Europe/Paris');
    expect(r.start.toISOString()).toBe('2026-09-30T22:00:00.000Z'); // CEST
    expect(r.end.toISOString()).toBe('2026-10-31T23:00:00.000Z'); // CET after DST end
  });

  it('computes ISO week keys', () => {
    expect(isoWeekKey('2026-11-14')).toBe('2026-W46');
    expect(isoWeekKey('2027-01-01')).toBe('2026-W53');
    expect(isoWeekKey('2027-01-04')).toBe('2027-W01');
  });
});

describe('MoneyBag', () => {
  it('never mixes currencies', () => {
    const bag = new MoneyBag().add('EUR', d(100)).add('USD', d(50)).add('EUR', d(-30));
    expectDec(bag.get('EUR'), 70);
    expectDec(bag.get('USD'), 50);
    expectDec(bag.get('GBP'), 0);
    expect(bag.currencies()).toEqual(['EUR', 'USD']);
    expect(bag.toJSON()).toEqual({ EUR: '70', USD: '50' });
  });
});

describe('quality', () => {
  it('keeps the worst status and de-duplicates issues', () => {
    const a = qualityIssue('PRICE_STALE', 'STALE', 'BTC price is 9 days old');
    const b = qualityIssue('FX_MISSING', 'MISSING', 'No USD rate');
    const merged = mergeQuality(a, b, a);
    expect(merged.status).toBe('MISSING');
    expect(merged.issues).toHaveLength(2);
  });
});

describe('FxTable', () => {
  const fx = new FxTable([
    { date: '2026-11-10', base: 'EUR', quote: 'USD', rate: d('1.08') },
    { date: '2026-11-13', base: 'EUR', quote: 'USD', rate: d('1.10') },
    { date: '2026-11-13', base: 'EUR', quote: 'GBP', rate: d('0.88') },
  ]);

  it('uses the latest rate on or before the date (never a future rate)', () => {
    expectDec(fx.getRate('EUR', 'USD', '2026-11-12').value!.rate, '1.08');
    expectDec(fx.getRate('EUR', 'USD', '2026-11-14').value!.rate, '1.10');
    const before = fx.getRate('EUR', 'USD', '2026-11-09');
    expect(before.value).toBeNull();
    expect(before.quality.status).toBe('MISSING');
  });

  it('treats stablecoins as USD by peg (USDT, USDC) and converts them through the EUR/USD rate', () => {
    expectDec(fx.getRate('USDT', 'USD', '2026-11-13').value!.rate, '1');
    expectDec(fx.getRate('USDT', 'USDC', '2026-11-13').value!.rate, '1');
    expectDec(fx.getRate('USD', 'USDC', '2026-11-13').value!.rate, '1');
    expectDec(fx.getRate('USDT', 'EUR', '2026-11-13').value!.rate, dec(1).div(d('1.10')).toFixed());
    expectDec(fx.getRate('EUR', 'USDC', '2026-11-13').value!.rate, '1.10');
    // no EUR/USD rate on or before the date → still MISSING, never a guessed rate
    expect(fx.getRate('USDT', 'EUR', '2026-11-09').value).toBeNull();
  });

  it('inverts and crosses rates', () => {
    expectDec(fx.convert(d(110), 'USD', 'EUR', '2026-11-13').value!, 100);
    // USD→GBP via EUR: 1/1.10 × 0.88 = 0.8
    expectDec(fx.getRate('USD', 'GBP', '2026-11-13').value!.rate, '0.8');
  });

  it('flags stale rates instead of hiding them', () => {
    const r = fx.getRate('EUR', 'USD', '2026-12-01');
    expect(r.value).not.toBeNull();
    expect(r.quality.status).toBe('STALE');
    expect(r.quality.issues[0]!.code).toBe('FX_STALE');
  });

  it('identity conversion is exact', () => {
    expectDec(fx.convert(d('12.34'), 'EUR', 'EUR', '2020-01-01').value!, '12.34');
  });
});
