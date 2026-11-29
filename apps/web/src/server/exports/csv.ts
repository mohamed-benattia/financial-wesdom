/**
 * RFC 4180 CSV with a UTF-8 BOM (so spreadsheet apps detect the encoding). Text cells that a
 * spreadsheet would execute as a formula (= + - @ tab CR) are prefixed with an apostrophe —
 * except plain numbers like "-12.5", which must stay numeric.
 */
const NUMBER = /^-?\d+(\.\d+)?$/;

export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && !NUMBER.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(header: string[], rows: Array<Array<string | number | null | undefined>>): string {
  return `﻿${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
