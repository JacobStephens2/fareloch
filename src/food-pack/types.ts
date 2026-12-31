export interface PackFood {
  code: string | null;
  name: string;
  brand: string | null;
  servingSize: number | null;
  servingUnit: 'g' | 'ml';
  servingLabel: string | null;
  /** Per 100 g or 100 ml. A number nobody knows is null, never 0. */
  per100: {
    calories: number | null;
    carbsG: number | null;
    proteinG: number | null;
    fatG: number | null;
    fiberG: number | null;
    sugarG: number | null;
  };
  source: 'openfoodfacts' | 'usda';
  sourceId: string;
  checked: 'label' | 'sources' | null;
  measures: { label: string; gramWeight: number }[];
}

export type PackStatus =
  | { state: 'absent' }
  | {
      state: 'online' | 'downloading' | 'ready';
      version: string;
      foods: number;
      bytes: number;
      downloadedBytes: number;
      /** Set when the site offers a newer pack than the one on this device. */
      update?: { version: string; bytes: number };
    };

export interface FoodPack {
  status(): Promise<PackStatus>;
  search(query: string, limit?: number): Promise<PackFood[]>;
  barcode(code: string): Promise<PackFood | null>;
  /** Resumes a stopped download, and installs a newer version over an older one. */
  download(onProgress?: (done: number, total: number) => void): Promise<void>;
  remove(): Promise<void>;
}

export type FoodPackErrorCode = 'absent' | 'network' | 'integrity' | 'storage' | 'cancelled';

export class FoodPackError extends Error {
  readonly code: FoodPackErrorCode;
  constructor(code: FoodPackErrorCode, message: string) {
    super(message);
    this.name = 'FoodPackError';
    this.code = code;
  }
}

/** Raise this when an older reader could not use a new pack; it then answers as if there were none. */
export const PACK_FORMAT = 2;

export const SECTIONS = ['boot', 'headIndex', 'headDocs', 'prefixes', 'tailBoot', 'tailIndex', 'tailDocs', 'codeBoot', 'codes', 'vocabulary'] as const;
export type Section = (typeof SECTIONS)[number];

export interface PackFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface PackManifest {
  format: number;
  version: string;
  created: string;
  foods: number;
  bytes: number;
  counts: Record<string, number>;
  licence: { text: string; sources: { name: string; licence: string; url: string; attribution: string }[] };
  /** File positions in `files`, in order, for each part of the pack. */
  sections: Record<Section, number[]>;
  files: PackFile[];
}

/** One line of the foods file the builder reads. */
export interface FoodRecord {
  code: string | null;
  name: string;
  brand?: string | null;
  sv?: number | null;
  su?: 'g' | 'ml';
  sl?: string | null;
  /** kcal, carbs, protein, fat, fibre and sugar per 100 g or ml; null when not known. */
  n: (number | null)[];
  src: 'openfoodfacts' | 'usda';
  id: string;
  ck?: 'label' | 'sources' | null;
  pop?: number;
  m?: [label: string, grams: number][];
  /** Id of the main entry for the same product. This one is then found by barcode only. */
  dup?: string;
  /** Set when `n` holds typical values and not the product's own; the pack then leaves them unknown. */
  est?: string | number | boolean;
}

export interface BuiltPack {
  manifest: PackManifest;
  contents: Map<string, Uint8Array>;
}
