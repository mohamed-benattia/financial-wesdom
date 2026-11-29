import type { Dec, Quality, Valued } from '@fcc/engine';

/** JSON-safe shapes for Client Components: decimals are exact strings, never numbers. */
export type DecString = string;
export interface ValuedDTO {
  value: DecString | null;
  quality: Quality;
}

export const s = (d: Dec | null | undefined): DecString | null => (d === null || d === undefined ? null : d.toFixed());
export const v = (x: Valued<Dec>): ValuedDTO => ({ value: x.value === null ? null : x.value.toFixed(), quality: x.quality });
