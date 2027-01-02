// Test foods and a pretend site. Imported by tests only.
import type { FileStore } from './store.ts';
import type { BuiltPack, FoodRecord, PackManifest } from './types.ts';

export function ordinary(id: string, name: string, n: FoodRecord['n'], m?: FoodRecord['m']): FoodRecord {
  return { code: null, name, brand: null, sv: null, su: 'g', sl: null, n, src: 'usda', id, ck: null, pop: 5, m };
}

export function product(code: string, name: string, brand: string | null, pop: number, extra: Partial<FoodRecord> = {}): FoodRecord {
  return { code, name, brand, sv: 30, su: 'g', sl: '1 serving', n: [400, 60, 10, 12, 3, 20], src: 'openfoodfacts', id: code, ck: null, pop, ...extra };
}

export const FOODS: FoodRecord[] = [
  ordinary('1', 'Bananas, raw', [89, 22.84, 1.09, 0.33, 2.6, 12.23], [['1 medium (7" long)', 118], ['1 cup', 150.5]]),
  ordinary('2', 'Banana chips', [519, 58.4, 2.3, 33.6, 7.7, 35.34]),
  ordinary('3', 'Egg, whole, raw, fresh', [143, 0.72, 12.56, 9.51, 0, 0.37], [['1 large', 50]]),
  ordinary('4', 'Eggnog', [88, 8.05, 4.55, 4.19, 0, 8.05]),
  ordinary('5', 'Chicken, broilers or fryers, breast, meat only, cooked, roasted', [165, 0, 31.02, 3.57, 0, 0]),
  ordinary('6', 'Chicken, breast, boneless, skinless, raw', [120, 0, 22.5, 2.62, 0, 0]),
  ordinary('7', 'Fish, tuna, raw', [109, 0, 24.4, 0.49, 0, 0]),
  ordinary('8', 'Tuna salad', [187, 9.41, 16.04, 9.26, 0, null]),
  ordinary('9', 'Pineapple, raw', [50, 13.12, 0.54, 0.12, 1.4, 9.85]),
  ordinary('10', 'Apples, raw, with skin', [52, 13.81, 0.26, 0.17, 2.4, 10.39]),
  product('0028400071888', 'Classic Potato Chips', "Lay's", 120, { sv: 28, sl: '15 chips', n: [571.43, 53.57, 7.14, 35.71, 3.57, 3.57], ck: 'label' }),
  product('0034000002467', 'Peanut Butter Cups', "Reese's", 90, { sv: 42, n: [500, 57.14, 11.9, 28.57, 4.76, 52.38], ck: 'sources' }),
  product('0037600106481', 'Creamy Peanut Butter', 'Skippy', 60),
  product('0051500255162', 'Peanut Butter', 'Jif', 40),
  product('0818290012371', 'Strawberry Greek Yogurt', 'Chobani', 50, { sv: 150, n: [80, 10, 8, 0, 0, 9.33] }),
  product('0818290019592', 'Greek Yogurt', 'Chobani', 20, { sv: 150 }),
  product('5449000000439', 'Coca-Cola', 'Coca-Cola', 200, { sv: 330, su: 'ml', n: [42, 10.6, 0, 0, null, 10.6] }),
  product('0041100000001', 'Chicken Breast Nuggets With Whole Grain Breading Family Size', 'Farm Co', 3),
  product('0012000001086', 'Jalapeño Crème Dip', 'Señor Rico', 2),
  product('0000000613644', 'Mac & Cheese', "Trader Joe's", 12),
  product('0000001000009', 'Banana Bread', null, 0),
  product('0000001000016', 'Cola', null, 1, { n: [null, null, null, null, null, null], sv: null, sl: null }),
  product('0000001000023', 'Banana', null, 0, { src: 'usda', id: '2779239' }),
  product('0000001000030', 'Banana', null, 0),
  // Number System 0 UPC-E 04252614 stands for UPC-A 042100005264.
  product('0042100005264', 'Lemon Lime Soda', 'Fizz', 7, { su: 'ml', sv: 355 }),
  product('96385074', 'Mint Gum', 'Chew', 4),
  product('123456789012345678901', 'Store Label Ham', null, 0),
];

/** Many more foods, so that parts of the pack span several blocks and files. */
export function manyFoods(count: number): FoodRecord[] {
  const first = ['Golden', 'Crunchy', 'Spicy', 'Smoky', 'Sweet', 'Tangy', 'Toasted', 'Frosted'];
  const second = ['Oat', 'Corn', 'Almond', 'Cheddar', 'Tomato', 'Maple', 'Pepper', 'Berry', 'Cocoa'];
  const third = ['Crackers', 'Bars', 'Soup', 'Cereal', 'Cookies', 'Sauce', 'Noodles'];
  return Array.from({ length: count }, (_, i) => product(String(20_000_000_000 + i * 97).padStart(13, '0'),
    `${first[i % 8]} ${second[i % 9]} ${third[i % 7]} ${i}`, `Maker ${i % 40}`, i % 11 ? 0 : i % 30, { n: [i % 500, i % 90, i % 40, i % 70, null, 0] }));
}

/** A site serving one pack, which tests can swap, damage or take offline. */
export class FakeSite {
  pack: BuiltPack | null;
  offline = false;
  ranges = true;
  requests: string[] = [];
  /** Changes an answer before it is sent. */
  tamper: (name: string, bytes: Uint8Array) => Uint8Array = (_, bytes) => bytes;

  constructor(pack: BuiltPack | null) {
    this.pack = pack;
  }

  readonly fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const name = url.replace('https://site.test/foods-pack/', '');
    this.requests.push(name);
    if (this.offline) throw new TypeError('Failed to fetch');
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!this.pack) return new Response('Not found', { status: 404 });
    if (name === 'manifest.json') return new Response(JSON.stringify(this.pack.manifest));
    const found = this.pack.contents.get(name);
    if (!found) return new Response('Not found', { status: 404 });
    const range = this.ranges && /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('Range') ?? '');
    const body = this.tamper(name, range ? found.subarray(Number(range[1]), Number(range[2]) + 1) : found);
    return new Response(new Uint8Array(body), { status: range ? 206 : 200 });
  };
}

export class MemoryStore implements FileStore {
  files = new Map<string, Uint8Array>();
  manifest?: PackManifest;
  /** Files that fit before the device refuses more. */
  room = Infinity;

  async has(names: string[]) { return new Set(names.filter(name => this.files.has(name))); }
  async get(name: string) { return this.files.get(name); }
  async put(name: string, bytes: Uint8Array) {
    if (this.files.size >= this.room) throw new DOMException('Full', 'QuotaExceededError');
    this.files.set(name, new Uint8Array(bytes));
  }
  async delete(names: string[]) { for (const name of names) this.files.delete(name); }
  async installed() { return this.manifest; }
  async install(manifest: PackManifest) {
    this.manifest = manifest;
    const keep = new Set(manifest.files.map(file => file.sha256));
    for (const name of this.files.keys()) if (!keep.has(name)) this.files.delete(name);
  }
  async clear() { this.files.clear(); this.manifest = undefined; }
}
