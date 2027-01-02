import { PackFiles, type Fetch } from './pack-files.ts';
import { PackReader } from './pack-reader.ts';
import { IndexedDbStore, type FileStore } from './store.ts';
import { FoodPackError, PACK_FORMAT, SECTIONS, type FoodPack, type PackFood, type PackManifest, type PackStatus } from './types.ts';

export interface EngineOptions {
  /** Folder of the pack, absolute, ending in a slash. */
  baseUrl: string;
  /** IndexedDB name; one per pack location. */
  storageName?: string;
  /** For tests and other hosts. `store: null` keeps nothing on the device. */
  fetch?: Fetch;
  store?: FileStore | null;
  retryDelay?: number;
}

interface OpenPack {
  manifest: PackManifest;
  files: PackFiles;
  reader: PackReader;
}

const DOWNLOADS_AT_ONCE = 4;
const ATTEMPTS = 4;
const ABSENT_FOR = 60_000;

/** The whole feature in one thread. `createFoodPack` normally runs it in a worker. */
export class FoodPackEngine implements FoodPack {
  private readonly baseUrl: string;
  private readonly fetch: Fetch;
  private readonly store?: FileStore;
  private readonly retryDelay: number;
  private opening?: Promise<OpenPack | null>;
  private absentUntil = 0;
  private updateCheck?: Promise<PackManifest | null>;
  private running?: { promise: Promise<void>; listeners: Set<(done: number, total: number) => void>; stop: AbortController; done: number; manifest?: PackManifest };

  constructor(options: EngineOptions) {
    this.baseUrl = options.baseUrl;
    this.fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.retryDelay = options.retryDelay ?? 1000;
    if (options.store !== undefined) this.store = options.store ?? undefined;
    else if (typeof indexedDB !== 'undefined') this.store = new IndexedDbStore(options.storageName ?? 'fareloch-food-pack');
  }

  private open(): Promise<OpenPack | null> {
    if (!this.opening) {
      if (Date.now() < this.absentUntil) return Promise.resolve(null);
      const opening = this.openPack();
      this.opening = opening;
      opening.then(pack => {
        if (pack) return;
        this.absentUntil = Date.now() + ABSENT_FOR;
        if (this.opening === opening) this.opening = undefined;
      }, () => { if (this.opening === opening) this.opening = undefined; });
    }
    return this.opening;
  }

  private async openPack(): Promise<OpenPack | null> {
    const installed = await this.store?.installed().catch(() => undefined);
    if (installed && readable(installed)) return this.use(installed, true);
    const manifest = await this.fetchManifest();
    return manifest && this.use(manifest, false);
  }

  private use(manifest: PackManifest, local: boolean): OpenPack {
    const files = new PackFiles({ manifest, baseUrl: this.baseUrl, fetch: this.fetch, store: this.store, local });
    const pack = { manifest, files, reader: new PackReader(manifest, files) };
    // The site may replace its pack while this one is open; the next query then starts from the new list.
    files.onGone = () => { if (!files.local) this.opening = undefined; };
    if (local) {
      setTimeout(() => void pack.reader.warm(() => new Promise(resolve => setTimeout(resolve))).catch(() => undefined));
    }
    return pack;
  }

  /** Null when the site has no pack. A single-page site may answer with its own html, which also means none. */
  private async fetchManifest(): Promise<PackManifest | null> {
    try {
      const response = await this.fetch(`${this.baseUrl}manifest.json`, { cache: 'no-cache' });
      if (!response.ok) return null;
      const manifest: unknown = JSON.parse(await response.text());
      return readable(manifest) ? manifest : null;
    } catch {
      return null;
    }
  }

  async status(): Promise<PackStatus> {
    const pack = await this.open().catch(() => null);
    if (!pack) return { state: 'absent' };
    const { version, foods, bytes } = pack.manifest;
    if (this.running) {
      const target = this.running.manifest ?? pack.manifest;
      return { state: 'downloading', version: target.version, foods: target.foods, bytes: target.bytes, downloadedBytes: this.running.done };
    }
    if (pack.files.local) {
      this.updateCheck ??= this.fetchManifest();
      const latest = await Promise.race([this.updateCheck, new Promise<null>(resolve => setTimeout(resolve, 1500, null))]);
      if (!latest) this.updateCheck = undefined;
      return {
        state: 'ready', version, foods, bytes, downloadedBytes: bytes,
        ...(latest && latest.version !== version ? { update: { version: latest.version, bytes: latest.bytes } } : {}),
      };
    }
    return { state: 'online', version, foods, bytes, downloadedBytes: await this.storedBytes(pack.manifest) };
  }

  private async storedBytes(manifest: PackManifest): Promise<number> {
    const names = manifest.files.map(file => file.sha256);
    const stored = await this.store?.has(names).catch(() => undefined);
    return manifest.files.reduce((sum, file) => sum + (stored?.has(file.sha256) ? file.bytes : 0), 0);
  }

  async search(query: string, limit = 20): Promise<PackFood[]> {
    return (await this.ask(reader => reader.search(query, limit))) ?? [];
  }

  async barcode(code: string): Promise<PackFood | null> {
    return (await this.ask(reader => reader.barcode(code))) ?? null;
  }

  /** The app must work as if there were no pack whenever the pack cannot answer. */
  private async ask<T>(question: (reader: PackReader) => Promise<T>): Promise<T | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const opening = this.open();
      try {
        const pack = await opening;
        return pack ? await question(pack.reader) : undefined;
      } catch {
        if (this.opening === opening) return undefined;
      }
    }
    return undefined;
  }

  download(onProgress?: (done: number, total: number) => void): Promise<void> {
    if (!this.running) {
      const running = { promise: Promise.resolve(), listeners: new Set<(done: number, total: number) => void>(), stop: new AbortController(), done: 0 };
      this.running = running;
      running.promise = this.install(running).finally(() => { if (this.running === running) this.running = undefined; });
    }
    if (onProgress) this.running.listeners.add(onProgress);
    return this.running.promise;
  }

  private async install(running: NonNullable<FoodPackEngine['running']>): Promise<void> {
    const { store } = this;
    const { signal } = running.stop;
    const current = await this.open();
    const manifest = await this.fetchManifest();
    if (!manifest) throw new FoodPackError(current ? 'network' : 'absent', 'The food pack is not available right now');
    if (!store) throw new FoodPackError('storage', 'This browser does not let the app keep files');
    running.manifest = manifest;
    let stored: Set<string>;
    try {
      stored = await store.has(manifest.files.map(file => file.sha256));
    } catch {
      throw new FoodPackError('storage', 'This browser does not let the app keep files');
    }
    const report = (bytes: number) => {
      running.done += bytes;
      for (const listener of running.listeners) listener(running.done, manifest.bytes);
    };
    report(manifest.files.reduce((sum, file) => sum + (stored.has(file.sha256) ? file.bytes : 0), 0));
    const files = new PackFiles({ manifest, baseUrl: this.baseUrl, fetch: this.fetch, local: false });
    const waiting = manifest.files.map((_, i) => i).filter(i => !stored.has(manifest.files[i].sha256));
    const fetchFiles = async () => {
      for (let file = waiting.shift(); file !== undefined && !signal.aborted; file = waiting.shift()) {
        const bytes = await this.persistently(() => files.download(file!, signal), signal);
        if (signal.aborted) break;
        try {
          await store.put(manifest.files[file].sha256, bytes);
        } catch {
          throw new FoodPackError('storage', 'There is not enough free space for the food pack');
        }
        if (!signal.aborted) report(bytes.length);
      }
    };
    const lanes = Array.from({ length: DOWNLOADS_AT_ONCE }, fetchFiles);
    try {
      await Promise.all(lanes);
    } catch (error) {
      // Nothing may still be writing once the caller hears of the failure.
      running.stop.abort();
      await Promise.allSettled(lanes);
      throw error;
    }
    if (signal.aborted) throw new FoodPackError('cancelled', 'The download was stopped');
    try {
      await store.install(manifest);
    } catch {
      throw new FoodPackError('storage', 'There is not enough free space for the food pack');
    }
    if (current?.files.local && current.manifest.version === manifest.version) return;
    this.updateCheck = Promise.resolve(manifest);
    this.opening = Promise.resolve(this.use(manifest, true));
  }

  private async persistently<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        if (attempt === ATTEMPTS || signal.aborted) throw error;
        await new Promise(resolve => setTimeout(resolve, this.retryDelay * 2 ** (attempt - 1)));
        if (signal.aborted) throw error;
      }
    }
  }

  async remove(): Promise<void> {
    const { running } = this;
    running?.stop.abort();
    await running?.promise.catch(() => undefined);
    await this.store?.clear().catch(() => undefined);
    this.opening = undefined;
    this.updateCheck = undefined;
    this.absentUntil = 0;
  }
}

function readable(value: unknown): value is PackManifest {
  const manifest = value as PackManifest | null;
  return manifest?.format === PACK_FORMAT && Array.isArray(manifest.files) && typeof manifest.version === 'string' &&
    SECTIONS.every(section => Array.isArray(manifest.sections?.[section]));
}
