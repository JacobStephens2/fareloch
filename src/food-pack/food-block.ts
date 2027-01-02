import { ByteReader, decodeText } from './bytes.ts';
import type { PackFood } from './types.ts';

export const FOODS_PER_BLOCK = 64;

/** Bits of the first byte stored for each food. */
export const FOOD_BIT = { usda: 1, ml: 2, checkedLabel: 4, checkedSources: 8, hasCode: 16, idIsCode: 32, hasMeasures: 64 } as const;

/** Codes are stored as steps up from the one before; a step past this wraps to a smaller code. */
export const CODE_CYCLE = 1e14;

/** Lengths a printed barcode can have; the block keeps which one so leading zeros come back. */
export const CODE_LENGTHS = [13, 12, 8, 14];

/**
 * A nutrient is 0 when unknown, else 1 + 3 * amount + unit:
 * unit 0 is whole numbers per serving, 1 is tenths per serving, 2 is hundredths per 100 g.
 * Labels are printed per serving, so most values fit in one byte and come back exactly.
 */
export function decodeNutrient(stored: number, servingSize: number | null): number | null {
  if (!stored) return null;
  const unit = (stored - 1) % 3;
  const amount = (stored - 1 - unit) / 3;
  if (unit === 2) return amount / 100;
  return Math.round((unit ? amount / 10 : amount) * 10000 / servingSize!) / 100;
}

/**
 * Reads one food. Columns: flags, code lengths, codes, serving sizes, six nutrients, then text for every food.
 * A search touches many blocks and wants one food from each, so nothing is built for the others.
 */
export function readFood(bytes: Uint8Array, at: number): PackFood {
  const reader = new ByteReader(bytes);
  const count = reader.varint();
  if (at >= count) throw new Error('Food pack block is damaged');
  const flags = reader.slice(count);
  const lengths = reader.slice(count);
  const flag = flags[at];
  let code: string | null = null;
  let coded = 0;
  for (let i = 0; i < count; i++) {
    if (!(flags[i] & FOOD_BIT.hasCode)) continue;
    coded = (coded + reader.varint()) % CODE_CYCLE;
    if (i === at) code = String(coded).padStart(CODE_LENGTHS[lengths[at]], '0');
  }
  const servingSize = pick(reader, count, at) / 100 || null;
  const nutrient = () => decodeNutrient(pick(reader, count, at), servingSize);
  const per100 = { calories: nutrient(), carbsG: nutrient(), proteinG: nutrient(), fatG: nutrient(), fiberG: nutrient(), sugarG: nutrient() };
  const name = line(reader, at);
  const brand = line(reader, at) || null;
  const servingLabel = line(reader, at) || null;
  let ids = 0;
  let measured = 0;
  for (let i = 0; i < at; i++) {
    if (!(flags[i] & FOOD_BIT.idIsCode)) ids++;
    if (flags[i] & FOOD_BIT.hasMeasures) measured++;
  }
  const id = line(reader, ids);
  const measures = line(reader, measured);
  return {
    code, name, brand, servingSize, servingUnit: flag & FOOD_BIT.ml ? 'ml' : 'g', servingLabel, per100,
    source: flag & FOOD_BIT.usda ? 'usda' : 'openfoodfacts',
    sourceId: flag & FOOD_BIT.idIsCode ? code! : id,
    checked: flag & FOOD_BIT.checkedLabel ? 'label' : flag & FOOD_BIT.checkedSources ? 'sources' : null,
    measures: flag & FOOD_BIT.hasMeasures
      ? measures.split('\t').map(measure => {
          const space = measure.indexOf(' ');
          return { gramWeight: Number(measure.slice(0, space)), label: measure.slice(space + 1) };
        })
      : [],
  };
}

/** Item `at` of a column of numbers; leaves the reader after the column. */
function pick(reader: ByteReader, count: number, at: number): number {
  let found = 0;
  for (let i = 0; i < count; i++) {
    const value = reader.varint();
    if (i === at) found = value;
  }
  return found;
}

const NEW_LINE = 10;

/** Line `at` of a column of text; leaves the reader after the column. */
function line(reader: ByteReader, at: number): string {
  const text = reader.slice(reader.varint());
  let start = 0;
  for (; at > 0; at--) {
    start = text.indexOf(NEW_LINE, start) + 1;
    if (!start) return '';
  }
  const end = text.indexOf(NEW_LINE, start);
  return decodeText(text.subarray(start, end < 0 ? text.length : end));
}
