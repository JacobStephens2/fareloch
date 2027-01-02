// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buildPack } from '../../scripts/food-pack/builder.mjs';
import { FoodPackEngine } from './engine';
import { FakeSite, FOODS, manyFoods, MemoryStore } from './fixture';
import type { BuiltPack } from './types';

let first: BuiltPack;
let second: BuiltPack;
const layout = { headDocs: 8, tailDocs: 32, tailIndex: 32, codes: 16 };
beforeAll(async () => {
  first = await buildPack([...FOODS, ...manyFoods(6000)], { version: 'one', fileKb: layout });
  second = await buildPack([...FOODS, ...manyFoods(6000), {
    code: '0099999000005', name: 'Brand New Granola', brand: 'Later', sv: 40, n: [450, 60, 9, 18, 6, 20], src: 'openfoodfacts', id: '0099999000005', pop: 0,
  }], { version: 'two', fileKb: layout });
});

function open(pack: BuiltPack | null, store: MemoryStore | null = new MemoryStore()) {
  const site = new FakeSite(pack);
  const start = () => new FoodPackEngine({ baseUrl: 'https://site.test/foods-pack/', fetch: site.fetch, store, retryDelay: 0 });
  return { site, store: store!, engine: start(), start };
}
const firstName = async (engine: FoodPackEngine, query: string) => (await engine.search(query, 5))[0]?.name;

describe('no pack on the site', () => {
  it('is absent and answers nothing, without asking on every key', async () => {
    const { site, engine } = open(null);
    expect(await engine.status()).toEqual({ state: 'absent' });
    expect(await engine.search('banana')).toEqual([]);
    expect(await engine.barcode('0028400071888')).toBeNull();
    expect(site.requests).toEqual(['manifest.json']);
    await expect(engine.download()).rejects.toMatchObject({ code: 'absent' });
  });

  it('is absent when the site answers with its own page, or offline', async () => {
    const page = new FoodPackEngine({ baseUrl: 'https://site.test/foods-pack/', store: null, fetch: async () => new Response('<!doctype html>') });
    expect(await page.status()).toEqual({ state: 'absent' });
    const { site, engine } = open(first);
    site.offline = true;
    expect(await engine.status()).toEqual({ state: 'absent' });
    expect(await engine.search('banana')).toEqual([]);
  });

  it('is absent for a pack made for a later app', async () => {
    const { engine } = open({ ...first, manifest: { ...first.manifest, format: 99 } });
    expect(await engine.status()).toEqual({ state: 'absent' });
  });
});

describe('before the download', () => {
  it('fetches only part of the pack for a search', async () => {
    const { site, engine } = open(first);
    expect(await firstName(engine, 'frosted')).toMatch(/^Frosted/);
    expect(site.requests.filter(name => /^(?:tail|code)/.test(name))).toEqual([]);
    expect(await engine.status()).toMatchObject({ state: 'online', version: 'one', foods: first.manifest.foods, downloadedBytes: 0 });
  });

  it('works on a host that ignores ranges', async () => {
    const { site, engine } = open(first);
    site.ranges = false;
    expect(await firstName(engine, 'smoky cheddar')).toMatch(/^Smoky Cheddar/);
    expect((await engine.barcode('0028400071888'))?.name).toBe('Classic Potato Chips');
  });

  it('works on another origin that refuses the Range header', async () => {
    const { site } = open(first);
    const engine = new FoodPackEngine({
      baseUrl: 'https://site.test/foods-pack/', store: null,
      fetch: async (url, init) => {
        if (new Headers(init?.headers).has('Range')) throw new TypeError('Failed to fetch');
        return site.fetch(url, init);
      },
    });
    expect(await firstName(engine, 'smoky cheddar')).toMatch(/^Smoky Cheddar/);
  });

  it('refuses a damaged answer, then recovers', async () => {
    const { site, engine } = open(first);
    site.tamper = (_, bytes) => bytes.map(byte => byte ^ 1);
    expect(await engine.search('banana')).toEqual([]);
    site.tamper = (_, bytes) => bytes;
    expect(await firstName(engine, 'banana')).toBe('Bananas, raw');
  });

  it('moves to the new version when the site replaces the one in use', async () => {
    const { site, engine } = open(first);
    await engine.status();
    site.pack = second;
    expect(await firstName(engine, 'new granola')).toBe('Brand New Granola');
  });
});

describe('download', () => {
  it('reports progress and then needs no network', async () => {
    const { site, engine, start } = open(first);
    const progress: number[] = [];
    await engine.download((done, total) => { expect(total).toBe(first.manifest.bytes); progress.push(done); });
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress[progress.length - 1]).toBe(first.manifest.bytes);
    site.offline = true;
    for (const pack of [engine, start()]) {
      expect(await pack.status()).toEqual({ state: 'ready', version: 'one', foods: first.manifest.foods, bytes: first.manifest.bytes, downloadedBytes: first.manifest.bytes });
      expect(await firstName(pack, 'tangy maple')).toMatch(/^Tangy Maple/);
      expect((await pack.barcode('028400071888'))?.name).toBe('Classic Potato Chips');
    }
  });

  it('resumes where it stopped', async () => {
    const { site, store, engine, start } = open(first);
    let served = 0;
    site.tamper = (_, bytes) => { if (++served > 5) site.offline = true; return bytes; };
    await expect(engine.download()).rejects.toMatchObject({ code: 'network' });
    const kept = store.files.size;
    expect(kept).toBeGreaterThan(0);
    site.offline = false;
    site.tamper = (_, bytes) => bytes;
    const again = start();
    expect(await again.status()).toMatchObject({ state: 'online', downloadedBytes: [...store.files.values()].reduce((sum, file) => sum + file.length, 0) });
    site.requests.length = 0;
    await again.download();
    expect(site.requests.filter(name => name !== 'manifest.json')).toHaveLength(first.manifest.files.length - kept);
    expect(await again.status()).toMatchObject({ state: 'ready' });
  });

  it('never installs a file that fails its check', async () => {
    const { site, store, engine } = open(first);
    const bad = first.manifest.files[3];
    site.tamper = (name, bytes) => (name === bad.name ? bytes.map((byte, i) => (i ? byte : byte ^ 1)) : bytes);
    await expect(engine.download()).rejects.toMatchObject({ code: 'integrity' });
    expect(store.files.has(bad.sha256)).toBe(false);
    expect(store.manifest).toBeUndefined();
    expect(await firstName(engine, 'banana')).toBe('Bananas, raw');
  });

  it('says so when the device refuses storage, and search still works online', async () => {
    const full = new MemoryStore();
    full.room = 2;
    const { engine } = open(first, full);
    await expect(engine.download()).rejects.toMatchObject({ code: 'storage' });
    expect(await firstName(engine, 'banana')).toBe('Bananas, raw');
    const none = open(first, null).engine;
    await expect(none.download()).rejects.toMatchObject({ code: 'storage' });
    expect(await firstName(none, 'banana')).toBe('Bananas, raw');
  });

  it('shares one download between callers', async () => {
    const { site, engine } = open(first);
    const seen = vi.fn();
    const downloads = [engine.download(), engine.download(seen)];
    expect(await engine.status()).toMatchObject({ state: 'downloading' });
    await Promise.all(downloads);
    expect(seen).toHaveBeenCalled();
    expect(site.requests.length).toBeLessThan(first.manifest.files.length + 4);
  });

  it('removes everything, even during a download', async () => {
    const { store, engine } = open(first);
    const download = engine.download();
    const stopped = expect(download).rejects.toMatchObject({ code: 'cancelled' });
    await engine.status();
    await engine.remove();
    await stopped;
    expect(store.files.size).toBe(0);
    await engine.download();
    await engine.remove();
    expect(store.files.size).toBe(0);
    expect(await engine.status()).toMatchObject({ state: 'online', downloadedBytes: 0 });
  });
});

describe('a new version', () => {
  it('is offered, fetches only what changed and replaces the old one', async () => {
    const { site, store, engine } = open(first);
    await engine.download();
    site.pack = second;
    const later = new FoodPackEngine({ baseUrl: 'https://site.test/foods-pack/', fetch: site.fetch, store, retryDelay: 0 });
    expect(await later.status()).toMatchObject({ state: 'ready', version: 'one', update: { version: 'two', bytes: second.manifest.bytes } });
    site.requests.length = 0;
    await later.download();
    expect(site.requests.filter(name => name !== 'manifest.json').length).toBeLessThan(second.manifest.files.length);
    site.offline = true;
    expect(await later.status()).toMatchObject({ state: 'ready', version: 'two' });
    expect(await firstName(later, 'new granola')).toBe('Brand New Granola');
    expect(new Set(store.files.keys())).toEqual(new Set(second.manifest.files.map(file => file.sha256)));
  });

  it('leaves the old pack working when it cannot finish', async () => {
    const { site, store, engine, start } = open(first);
    await engine.download();
    site.pack = second;
    let served = 0;
    site.tamper = (_, bytes) => { if (++served > 2) site.offline = true; return bytes; };
    await expect(engine.download()).rejects.toMatchObject({ code: 'network' });
    for (const pack of [engine, start()]) {
      expect(await firstName(pack, 'banana')).toBe('Bananas, raw');
      expect(await pack.status()).toMatchObject({ state: 'ready', version: 'one' });
    }
    expect(store.manifest?.version).toBe('one');
  });
});

describe('a file damaged on the device', () => {
  async function damaged() {
    const { site, store, engine, start } = open(first);
    await engine.download();
    const boot = first.manifest.files[first.manifest.sections.boot[0]].sha256;
    store.files.set(boot, store.files.get(boot)!.map(byte => byte ^ 255));
    return { site, store, boot, engine: start() };
  }

  it('is fetched again', async () => {
    const { store, boot, engine } = await damaged();
    expect(await firstName(engine, 'banana')).toBe('Bananas, raw');
    await vi.waitFor(() => expect(store.files.has(boot)).toBe(true));
  });

  it('gives no results offline, rather than wrong ones', async () => {
    const { site, engine } = await damaged();
    site.offline = true;
    expect(await engine.search('banana')).toEqual([]);
    expect(await engine.barcode('0028400071888')).toBeNull();
  });
});
