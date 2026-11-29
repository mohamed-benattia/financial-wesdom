import { type Dec, parseDecimal } from '@fcc/engine';

/**
 * Parse a number typed by a person ("1 234,56", "1.234,56", "1234.56") with the same parser the
 * server uses. Returns null for blank or unreadable input — callers must treat null as "unknown",
 * never as zero.
 */
export function parseTyped(input: string | null | undefined): Dec | null {
  if (input == null || input.trim() === '') return null;
  try {
    return parseDecimal(input);
  } catch {
    return null;
  }
}
