// @vitest-environment node
import { deflateRawSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPack, encodeNutrient, memoryReader } from '../../scripts/food-pack/builder.mjs';
import { FOODS, manyFoods, ordinary, product } from './fixture';
import { decodeNutrient } from './food-block';
import { inflate } from './inflate';
import type { PackReader } from './pack-reader';
import { hash, sha256 } from './sha256';
import { indexWords } from './text';
import type { FoodRecord } from './types';

let reader: PackReader;
let large: PackReader;
beforeAll(async () => {
  reader = memoryReader(await buildPack(FOODS));
  large = memoryReader(await buildPack([...FOODS, ...manyFoods(6000)], { fileKb: { headDocs: 4, tailDocs: 16, tailIndex: 8 } }));
});
const names = async (query: string, limit = 5) => (await reader.search(query, limit)).map(food => food.name);

describe('records', () => {
  it('keeps every field, and an unknown number stays unknown', async () => {
    expect(await reader.barcode('0028400071888')).toEqual({
      code: '0028400071888', name: 'Classic Potato Chips', brand: "Lay's", servingSize: 28, servingUnit: 'g', servingLabel: '15 chips',
      per100: { calories: 571.43, carbsG: 53.57, proteinG: 7.14, fatG: 35.71, fiberG: 3.57, sugarG: 3.57 },
      source: 'openfoodfacts', sourceId: '0028400071888', checked: 'label', measures: [],
    });
    expect((await reader.barcode('5449000000439'))).toMatchObject({ servingUnit: 'ml', per100: { proteinG: 0, fatG: 0, fiberG: null } });
    expect((await reader.search('cola', 5)).find(food => food.name === 'Cola')).toMatchObject({ servingSize: null, per100: { calories: null, sugarG: null } });
    expect((await reader.search('banana', 1))[0]).toMatchObject({
      code: null, source: 'usda', sourceId: '1', measures: [{ label: '1 medium (7" long)', gramWeight: 118 }, { label: '1 cup', gramWeight: 150.5 }],
    });
    expect(await reader.barcode('0000001000023')).toMatchObject({ source: 'usda', sourceId: '2779239', code: '0000001000023' });
  });

  it('gives back every food of a pack with many blocks', async () => {
    for (const food of manyFoods(6000).filter((_, i) => i % 97 === 0)) {
      const found = await large.barcode(food.code!);
      expect(found).toMatchObject({ code: food.code, name: food.name, brand: food.brand });
      expect(Object.values(found!.per100)).toEqual(food.n);
    }
  });

  it('stores nutrients to the hundredth whatever the serving', () => {
    for (let i = 0; i < 5000; i++) {
      const value = Math.round((i * 7919) % 90000) / 100;
      const serving = [0, 30, 28.35, 240, 1.5][i % 5];
      const back = decodeNutrient(encodeNutrient(value, Math.round(serving * 100)), serving || null)!;
      expect(Math.abs(back - value)).toBeLessThan(0.0102);
    }
    expect(decodeNutrient(encodeNutrient(0, 3000), 30)).toBe(0);
    expect(decodeNutrient(encodeNutrient(null, 3000), 30)).toBeNull();
  });
});

const unknown: FoodRecord['n'] = [null, null, null, null, null, null];

describe('second entries and typical values', () => {
  const open = async (foods: FoodRecord[]) => memoryReader(await buildPack(foods));

  it('shows only the main entry of a product in search and still finds the barcode of the other', async () => {
    const pack = await open([
      product('0011110043115', 'White Cooking Wine', 'Kroger', 1),
      product('0011110044563', 'White Cooking Wine Family', 'Kroger', 9, { dup: '0011110043115', n: [50, 1, 0, 0, null, 0] }),
      product('0011110044570', 'Red Cooking Wine', 'Kroger', 1, { dup: 'gone' }),
      product('0011110044587', 'Rice Cooking Wine', 'Kroger', 1, { dup: '0011110044594' }),
      product('0011110044594', 'Rice Cooking Wine', 'Kroger', 5, { n: unknown }),
    ]);
    expect((await pack.search('cooking wine', 10)).map(food => food.code).sort())
      .toEqual(['0011110043115', '0011110044570', '0011110044587']);
    expect(await pack.barcode('0011110044563')).toMatchObject({ name: 'White Cooking Wine Family', per100: { calories: 50 } });
  });

  it('never gives typical values as the food\'s own', async () => {
    const pack = await open([product('0011110043115', 'Pear Nectar', 'Kroger', 50, { est: 'same category, 400 products' })]);
    const [food] = await pack.search('pear nectar', 1);
    expect(food).toMatchObject({ name: 'Pear Nectar', servingSize: 30 });
    expect(Object.values(food.per100)).toEqual(unknown);
    expect(Object.values((await pack.barcode('0011110043115'))!.per100)).toEqual(unknown);
  });

  it('puts products without calories below complete ones', async () => {
    const pack = await open([
      product('0011110043115', 'Pear Nectar', 'Kroger', 900, { n: unknown }),
      product('0011110043122', 'Organic Pear Nectar Drink From Concentrate', 'Goya', 0),
      ordinary('1', 'Pear nectar, canned', [60, 15.8, 0.1, 0, 0.6, 15.2]),
    ]);
    expect((await pack.search('pear nectar', 3)).map(food => food.brand)).toEqual([null, 'Goya', 'Kroger']);
  });

  it('puts a product of the brand above its parent company and dishes made with it', async () => {
    const pack = await open([
      ordinary('1', "McDonald's, McFlurry with Oreo cookies", [165, 25, 4, 6, 0, 20]),
      ordinary('2', 'Nabisco, Oreo Crunchies, cookie crumb topping', [480, 70, 5, 21, 3, 40]),
      product('0011110043115', 'Oreo Ice Cream', 'Breyers', 400),
      ...['Golden', 'Mint', 'Thins', 'Double Stuf', 'Minis', 'Lemon'].map((name, i) =>
        product(`004400000${i}108`, i % 2 ? `${name} Sandwich Cookies` : `Oreo ${name}`, 'Oreo', 12)),
    ]);
    for (const query of ['oreo', 'oreos', 'oreo cookies']) {
      expect((await pack.search(query, 5)).slice(0, 2).map(food => food.brand), query).toEqual(['Oreo', 'Oreo']);
    }
  });

  it('prefers the common spelling to a misspelling that some products share', async () => {
    const pack = await open([
      ordinary('1', 'Broccoli, raw', [34, 6.6, 2.8, 0.4, 2.6, 1.7]),
      ...Array.from({ length: 200 }, (_, i) => product(String(20_000_000_000 + i * 97).padStart(13, '0'), `Broccoli Florets ${i}`, 'Farm', 1)),
      ...Array.from({ length: 6 }, (_, i) => product(String(30_000_000_000 + i * 97).padStart(13, '0'), `Brocolli ${i}`, 'Shop', 300)),
      // One letter from a common word and still a word of its own.
      ...Array.from({ length: 200 }, (_, i) => product(String(40_000_000_000 + i * 97).padStart(13, '0'), `Egg Noodles ${i}`, 'Farm', 100)),
      ...Array.from({ length: 6 }, (_, i) => product(String(50_000_000_000 + i * 97).padStart(13, '0'), `Cheddy Mac ${i}`, 'Goodles', 0)),
    ]);
    expect((await pack.search('brocolli', 3))[0].name).toBe('Broccoli, raw');
    expect((await pack.search('goodles', 3)).map(food => food.brand)).toEqual(['Goodles', 'Goodles', 'Goodles']);
  });

  it('puts an everyday food above other plain ones', async () => {
    const pack = await open([ordinary('1', 'Strawberry', [254, 66, 0, 0, 1, 27]), { ...ordinary('2', 'Strawberries', [32, 7.7, 0.7, 0.3, 2, 4.9]), pop: 3000 }]);
    expect((await pack.search('strawberry', 2))[0].name).toBe('Strawberries');
  });
});

describe('ranking', () => {
  it('puts the plain food first', async () => {
    expect((await names('banana'))[0]).toBe('Bananas, raw');
    expect((await names('bananas'))[0]).toBe('Bananas, raw');
    expect((await names('egg'))[0]).toBe('Egg, whole, raw, fresh');
    expect((await names('eggs'))[0]).toBe('Egg, whole, raw, fresh');
    expect((await names('chicken breast', 2)).every(name => name.startsWith('Chicken, b'))).toBe(true);
    expect((await names('tuna'))[0]).toBe('Fish, tuna, raw');
    expect((await names('apple'))).not.toContain('Pineapple, raw');
  });

  it('finds words in any order across name and brand', async () => {
    expect((await names('chobani greek yogurt'))[0]).toBe('Greek Yogurt');
    expect((await names('yogurt chobani strawberry'))[0]).toBe('Strawberry Greek Yogurt');
    expect((await names('jif peanut butter'))[0]).toBe('Peanut Butter');
    expect((await names("reese's"))[0]).toBe('Peanut Butter Cups');
    expect((await names('reeses'))[0]).toBe('Peanut Butter Cups');
  });

  it('answers from the first letter on', async () => {
    for (let length = 1; length <= 6; length++) expect((await names('banana'.slice(0, length))), 'banana'.slice(0, length)).toContain('Bananas, raw');
    expect((await names('peanut b'))[0]).toMatch(/Peanut Butter/);
  });

  it('ignores accents, filler words and case', async () => {
    expect(await names('jalapeno creme')).toEqual(['Jalapeño Crème Dip']);
    expect(await names('JALAPEÑO')).toEqual(['Jalapeño Crème Dip']);
    expect((await names('mac and cheese'))[0]).toBe('Mac & Cheese');
  });

  it('forgives one slip and joined words', async () => {
    expect((await names('bananna'))[0]).toBe('Bananas, raw');
    expect((await names('chiken brest'))[0]).toMatch(/^Chicken, b/);
    expect((await names('strawbery yogurt'))[0]).toBe('Strawberry Greek Yogurt');
    expect((await names('pinneaple'))[0]).toBe('Pineapple, raw');
    expect((await names('peanutbutter'))[0]).toMatch(/Peanut Butter/);
    expect((await names('cocacola'))[0]).toBe('Coca-Cola');
  });

  it('leaves out one unknown word rather than answer nothing', async () => {
    expect(await names('chobani greek yogurt zzyzx')).toContain('Greek Yogurt');
  });

  it('shows a repeated food once', async () => {
    expect((await names('banana', 20)).filter(name => name === 'Banana')).toHaveLength(1);
  });

  it('copes with anything typed', async () => {
    for (const query of ['', ' ', '!!!', 'the', 'constructor', '__proto__', '🍌', 'a'.repeat(5000), 'a b c d e f g h i j k l m n']) {
      expect(Array.isArray(await reader.search(query)), query).toBe(true);
    }
    expect(await reader.search('banana', 0)).toEqual([]);
  });

  it('finds foods in the long tail', async () => {
    expect((await large.search('smoky cheddar 3', 50)).length).toBeGreaterThan(5);
    expect((await large.search('crunchy corn bars 1', 5))[0].name).toMatch(/^Crunchy Corn Bars/);
  });
});

describe('barcodes', () => {
  it('matches UPC-A, EAN-13, UPC-E and padded forms', async () => {
    for (const form of ['028400071888', '0028400071888', '28400071888', '00028400071888']) {
      expect((await reader.barcode(form))?.name, form).toBe('Classic Potato Chips');
    }
    expect((await reader.barcode('04252614'))?.name).toBe('Lemon Lime Soda');
    expect((await reader.barcode('96385074'))).toMatchObject({ name: 'Mint Gum', code: '96385074' });
  });

  it('answers null for an unknown code', async () => {
    for (const code of ['0000000000017', '9999999999994', '1', 'banana']) expect(await reader.barcode(code)).toBeNull();
  });
});

describe('building blocks', () => {
  it('unpacks what zlib packs, with and without a dictionary', () => {
    const text = Buffer.from(FOODS.map(food => JSON.stringify(food)).join('\n').repeat(3));
    const random = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 2654435761) >>> 24));
    const dictionary = Buffer.from('"brand":null,"sv":30,"su":"g","sl":"1 serving"');
    for (const data of [text, random, Buffer.alloc(0), Buffer.alloc(100_000)]) {
      for (const level of [0, 1, 9]) {
        expect(Buffer.from(inflate(deflateRawSync(data, { level }), data.length)).equals(data)).toBe(true);
        expect(Buffer.from(inflate(deflateRawSync(data, { level, dictionary }), data.length, dictionary)).equals(data)).toBe(true);
      }
    }
  });

  it('refuses damaged data instead of returning it or hanging', () => {
    const packed = deflateRawSync(Buffer.from('chicken breast '.repeat(200)));
    expect(() => inflate(packed.subarray(0, 10), 3000)).toThrow();
    expect(() => inflate(packed, 2999)).toThrow();
    expect(() => inflate(Buffer.from([7, 255, 255, 255]), 100)).toThrow();
  });

  it('hashes the same with and without crypto.subtle', async () => {
    for (const length of [0, 1, 55, 56, 64, 1000]) {
      const bytes = Uint8Array.from({ length }, (_, i) => i * 31);
      expect(Buffer.from(hash(bytes)).toString('hex')).toBe(await sha256(bytes));
    }
  });

  it('keeps one form for singular and plural', () => {
    for (const [one, many] of [['cookie', 'cookies'], ['berry', 'berries'], ['tomato', 'tomatoes'], ['peach', 'peaches'], ['leaf', 'leaves'],
      ['fry', 'fries'], ['pie', 'pies'], ['egg', 'eggs'], ['cheese', 'cheeses'], ['sandwich', 'sandwiches'], ['yoghurt', 'yogurts']]) {
      expect(indexWords(many), many).toEqual(indexWords(one));
    }
    expect(indexWords('hummus swiss asparagus')).toEqual(['hummus', 'swiss', 'asparagus']);
  });
});
