import { describe, expect, it } from 'vitest';
import { formatMoney, formatPercent, signOf } from '@/lib/format';

describe('formatting', () => {
  it('formats exact decimal strings in French and English', () => {
    const nbsp = /[  ]/g;
    expect(formatMoney('1234.565', { locale: 'fr-FR', currency: 'EUR' }).replace(nbsp, ' ')).toBe('1 234,57 €');
    expect(formatMoney('0.1', { locale: 'en-GB', currency: 'USD' })).toBe('US$0.10');
    expect(formatMoney('150', { locale: 'fr-FR', currency: 'EUR', signed: true }).replace(nbsp, ' ')).toBe('+150,00 €');
    expect(formatMoney(null, { locale: 'fr-FR', currency: 'EUR' })).toBe('—');
    // beyond float precision: still exact
    expect(formatMoney('12345678901234567.89', { locale: 'en-US', currency: 'EUR' })).toBe('€12,345,678,901,234,567.89');
  });
  it('percent and sign', () => {
    expect(formatPercent('0.2142857', { locale: 'en-GB', decimals: 2 })).toBe('21.43%');
    expect(signOf('-0.00')).toBe(0);
    expect(signOf('-3')).toBe(-1);
    expect(signOf('0.01')).toBe(1);
  });
});
