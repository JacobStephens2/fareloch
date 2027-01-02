import type { PackManifest } from './types.ts';

/**
 * Keeps pack files on this device, named by their sha256, so two versions share what did not change.
 * IndexedDB is the one store that works alike in Chrome's Android WebView, iOS Safari and Capacitor without
 * a service worker: Cache Storage needs https, and the synchronous file access of OPFS is recent on iOS.
 */
export interface FileStore {
  has(names: string[]): Promise<Set<string>>;
  get(name: string): Promise<Uint8Array | undefined>;
  put(name: string, bytes: Uint8Array): Promise<void>;
  delete(names: string[]): Promise<void>;
  installed(): Promise<PackManifest | undefined>;
  /** Makes a complete download the pack in use, in one step, and drops files it does not need. */
  install(manifest: PackManifest): Promise<void>;
  clear(): Promise<void>;
}

const FILES = 'files';
const META = 'meta';

export class IndexedDbStore implements FileStore {
  private db?: Promise<IDBDatabase>;
  private readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(this.name, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(FILES);
        request.result.createObjectStore(META);
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        // Safari drops the connection when the app sleeps; the next call opens a new one.
        db.onclose = () => { this.db = undefined; };
        db.onversionchange = () => { db.close(); this.db = undefined; };
        resolve(db);
      };
    }).catch(error => { this.db = undefined; throw error; });
    return this.db;
  }

  private async run<T>(mode: IDBTransactionMode, work: (files: IDBObjectStore, meta: IDBObjectStore) => IDBRequest<T> | void, retry = true): Promise<T | undefined> {
    const db = await this.open();
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction([FILES, META], mode);
    } catch (error) {
      this.db = undefined;
      if (retry) return this.run(mode, work, false);
      throw error;
    }
    return new Promise((resolve, reject) => {
      const request = work(transaction.objectStore(FILES), transaction.objectStore(META));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('Storage refused the change'));
    });
  }

  async has(names: string[]): Promise<Set<string>> {
    const keys = new Set(await this.run('readonly', files => files.getAllKeys()));
    return new Set(names.filter(name => keys.has(name)));
  }

  async get(name: string): Promise<Uint8Array | undefined> {
    const found = await this.run<ArrayBuffer | undefined>('readonly', files => files.get(name));
    return found && new Uint8Array(found);
  }

  async put(name: string, bytes: Uint8Array): Promise<void> {
    const own = bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
    await this.run('readwrite', files => { files.put(own, name); });
  }

  async delete(names: string[]): Promise<void> {
    await this.run('readwrite', files => { for (const name of names) files.delete(name); });
  }

  installed(): Promise<PackManifest | undefined> {
    return this.run<PackManifest | undefined>('readonly', (_, meta) => meta.get('installed'));
  }

  async install(manifest: PackManifest): Promise<void> {
    const keep = new Set(manifest.files.map(file => file.sha256));
    await this.run('readwrite', (files, meta) => {
      meta.put(manifest, 'installed');
      const keys = files.getAllKeys();
      keys.onsuccess = () => { for (const key of keys.result) if (!keep.has(String(key))) files.delete(key); };
    });
  }

  async clear(): Promise<void> {
    await this.run('readwrite', (files, meta) => { files.clear(); meta.clear(); });
  }
}
