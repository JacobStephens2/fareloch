import { vi } from 'vitest';
import type { PackFood, PackStatus } from '../food-pack';

export function packFood(name: string, over: Partial<PackFood> = {}): PackFood {
  return {
    code: '0012345678905', name, brand: null, servingSize: 40, servingUnit: 'g', servingLabel: '1/2 cup',
    per100: { calories: 380, carbsG: 67.7, proteinG: 13.2, fatG: 6.5, fiberG: 10.1, sugarG: 1 },
    source: 'openfoodfacts', sourceId: '0012345678905', checked: null, measures: [], ...over,
  };
}

export function fakePack(found: PackFood[] = [], state: 'absent' | 'online' | 'ready' = 'ready') {
  const status: PackStatus = state === 'absent'
    ? { state } : { state, version: '2026-12-31', foods: 300_000, bytes: 42_000_000, downloadedBytes: state === 'ready' ? 42_000_000 : 0 };
  return {
    status: vi.fn(async (): Promise<PackStatus> => status),
    search: vi.fn(async (_query: string, _limit?: number): Promise<PackFood[]> => found),
    barcode: vi.fn(async (_code: string): Promise<PackFood | null> => null),
    download: vi.fn(async (_onProgress?: (done: number, total: number) => void): Promise<void> => {}),
    remove: vi.fn(async (): Promise<void> => {}),
  };
}
