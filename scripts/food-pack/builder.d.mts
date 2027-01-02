import type { PackReader } from '../../src/food-pack/pack-reader';
import type { BuiltPack, FoodRecord, Section } from '../../src/food-pack/types';

export type { BuiltPack, FoodRecord };
export function buildPack(records: Iterable<FoodRecord> | AsyncIterable<FoodRecord>, options?: {
  version?: string;
  created?: string;
  ext?: string;
  fileKb?: Partial<Record<Section, number>>;
  log?: (message: string) => void;
}): Promise<BuiltPack>;
export function memoryReader(pack: BuiltPack): PackReader;
export function pack(bytes: Uint8Array, dictionary?: Uint8Array): Uint8Array;
export function encodeNutrient(value: number | null, serving: number): number;
