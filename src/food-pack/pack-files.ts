import type { FileSource } from './pack-reader.ts';
import { sha256 } from './sha256.ts';
import type { FileStore } from './store.ts';
import { FoodPackError, type PackManifest } from './types.ts';

const MEMORY_BUDGET = 24 * 1024 * 1024;
/** Smaller files are fetched whole, so they are checked and serve the next keystroke too. */
const WHOLE_FILE_BYTES = 40 * 1024;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Files of one pack version: from memory, then this device, then the site. */
export class PackFiles implements FileSource {
  /** True once every file is on this device. */
  local: boolean;
  /** Called when the site no longer has a file of this version. */
  onGone?: () => void;
  private readonly manifest: PackManifest;
  private readonly baseUrl: string;
  private readonly fetch: Fetch;
  private readonly store?: FileStore;
  private readonly whole = new Map<number, Promise<Uint8Array>>();
  private memory = 0;
  private ranges = true;
  private gone = false;

  constructor(options: { manifest: PackManifest; baseUrl: string; fetch: Fetch; store?: FileStore; local: boolean }) {
    this.manifest = options.manifest;
    this.baseUrl = options.baseUrl;
    this.fetch = options.fetch;
    this.store = options.store;
    this.local = options.local;
  }

  async read(file: number, start: number, end: number): Promise<Uint8Array> {
    const { bytes } = this.manifest.files[file];
    if (!this.whole.has(file) && !this.local && this.ranges && bytes > WHOLE_FILE_BYTES && end - start < bytes / 2) {
      const stored = this.store && (await this.store.has([this.manifest.files[file].sha256]).catch(() => null))?.size;
      const part = stored ? null : await this.fetchRange(file, start, end);
      if (part) return part;
    }
    return (await this.readWhole(file)).subarray(start, end);
  }

  private async fetchRange(file: number, start: number, end: number): Promise<Uint8Array | null> {
    let response: Response;
    let body: Uint8Array;
    try {
      response = await this.request(file, { headers: { Range: `bytes=${start}-${end - 1}` } });
      body = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      // Another origin may allow plain requests and refuse this header. If the whole file arrives, stop asking for parts.
      if (this.gone) throw error;
      await this.readWhole(file);
      this.ranges = false;
      return null;
    }
    if (response.status === 206 && body.length === end - start) return body;
    // This host ignores ranges, so the whole file has arrived. Keep it.
    this.ranges = false;
    if (response.status === 200) this.keep(file, this.check(file, body));
    return null;
  }

  private readWhole(file: number): Promise<Uint8Array> {
    const held = this.whole.get(file);
    if (held) {
      this.whole.delete(file);
      this.whole.set(file, held);
      return held;
    }
    return this.keep(file, this.fromStore(file).then(bytes => bytes ?? this.download(file)));
  }

  private keep(file: number, pending: Promise<Uint8Array>): Promise<Uint8Array> {
    this.whole.set(file, pending);
    this.memory += this.manifest.files[file].bytes;
    pending.catch(() => this.forget(file, pending));
    for (const [other, held] of this.whole) {
      if (this.memory <= MEMORY_BUDGET || other === file) break;
      this.forget(other, held);
    }
    return pending;
  }

  private forget(file: number, pending: Promise<Uint8Array>): void {
    if (this.whole.get(file) !== pending) return;
    this.whole.delete(file);
    this.memory -= this.manifest.files[file].bytes;
  }

  /** A stored file that fails its check is dropped and fetched again, now or by the next download. */
  private async fromStore(file: number): Promise<Uint8Array | undefined> {
    const { store } = this;
    const { sha256: name } = this.manifest.files[file];
    const bytes = await store?.get(name).catch(() => undefined);
    if (!bytes) return undefined;
    try {
      return await this.check(file, bytes);
    } catch {
      await store!.delete([name]).catch(() => undefined);
      return undefined;
    }
  }

  /** Fetches and checks one whole file. An installed pack repairs its copy on the way. */
  async download(file: number, signal?: AbortSignal): Promise<Uint8Array> {
    const response = await this.request(file, { signal });
    let body: Uint8Array;
    try {
      body = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw new FoodPackError('network', 'The connection dropped');
    }
    const bytes = await this.check(file, body);
    if (this.local) await this.store?.put(this.manifest.files[file].sha256, bytes).catch(() => undefined);
    return bytes;
  }

  private async request(file: number, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetch(this.baseUrl + this.manifest.files[file].name, init);
    } catch {
      throw new FoodPackError('network', 'The food pack could not be reached');
    }
    if (response.status === 404 || response.status === 410) {
      this.gone = true;
      this.onGone?.();
    }
    if (!response.ok) throw new FoodPackError('network', `The food pack answered ${response.status}`);
    return response;
  }

  private async check(file: number, bytes: Uint8Array): Promise<Uint8Array> {
    const expected = this.manifest.files[file];
    if (bytes.length !== expected.bytes || await sha256(bytes) !== expected.sha256) {
      throw new FoodPackError('integrity', `Food pack file ${expected.name} is damaged`);
    }
    return bytes;
  }
}
