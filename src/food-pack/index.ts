import type { FoodPackEngine } from './engine.ts';
import { FoodPackError, type FoodPack, type FoodPackErrorCode } from './types.ts';

export { FoodPackError } from './types.ts';
export type { FoodPack, FoodPackErrorCode, PackFood, PackStatus } from './types.ts';

type Call =
  | { method: 'status' | 'remove' | 'download' }
  | { method: 'search'; query: string; limit?: number }
  | { method: 'barcode'; code: string };
export type WorkerRequest = ({ id: number } & Call) | { method: 'start'; baseUrl: string; storageName?: string };
export type WorkerReply = {
  id: number;
  result?: unknown;
  progress?: [done: number, total: number];
  error?: { code: FoodPackErrorCode; message: string };
};

export interface FoodPackOptions {
  /** Folder holding manifest.json, for example `/foods-pack/`. Relative to the page. */
  baseUrl: string;
  storageName?: string;
  /** Starts the worker another way, for a page that is one plain script. */
  startWorker?: () => Worker;
}

interface Waiting {
  call: Call;
  onProgress?: (done: number, total: number) => void;
  resolve: (value: never) => void;
  reject: (error: Error) => void;
}

/** Nothing is loaded or fetched until the first call. Only `download` rejects; the rest answer "nothing found". */
export function createFoodPack(options: FoodPackOptions): FoodPack {
  const folder = new URL(options.baseUrl, document.baseURI).href;
  const baseUrl = folder.endsWith('/') ? folder : `${folder}/`;
  const waiting = new Map<number, Waiting>();
  let worker: Worker | null | undefined;
  let engine: Promise<FoodPackEngine> | undefined;
  let nextId = 1;

  function start(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    try {
      const started = options.startWorker?.() ?? new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      started.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
        const request = waiting.get(data.id);
        if (!request) return;
        if (data.progress) {
          request.onProgress?.(...data.progress);
          return;
        }
        waiting.delete(data.id);
        if (data.error) request.reject(new FoodPackError(data.error.code, data.error.message));
        else request.resolve(data.result as never);
      };
      // A worker that cannot start (or runs out of memory) hands its open questions to this thread.
      started.onerror = event => {
        event.preventDefault?.();
        started.terminate();
        worker = null;
        for (const [id, request] of [...waiting]) {
          waiting.delete(id);
          runHere(request);
        }
      };
      started.postMessage({ method: 'start', baseUrl, storageName: options.storageName } satisfies WorkerRequest);
      return started;
    } catch {
      return null;
    }
  }

  function runHere({ call, onProgress, resolve, reject }: Waiting) {
    engine ??= import('./engine.ts').then(module => new module.FoodPackEngine({ baseUrl, storageName: options.storageName }));
    engine.then((here): Promise<unknown> => {
      switch (call.method) {
        case 'status': return here.status();
        case 'search': return here.search(call.query, call.limit);
        case 'barcode': return here.barcode(call.code);
        case 'download': return here.download(onProgress);
        case 'remove': return here.remove();
      }
    }).then(value => resolve(value as never), reject);
  }

  function ask<T>(call: Call, onProgress?: Waiting['onProgress']): Promise<T> {
    if (worker === undefined) worker = start();
    return new Promise<T>((resolve, reject) => {
      const request = { call, onProgress, resolve: resolve as Waiting['resolve'], reject };
      if (!worker) {
        runHere(request);
        return;
      }
      const id = nextId++;
      waiting.set(id, request);
      worker.postMessage({ id, ...call } satisfies WorkerRequest);
    });
  }

  return {
    status: () => ask<Awaited<ReturnType<FoodPack['status']>>>({ method: 'status' }).catch(() => ({ state: 'absent' as const })),
    search: (query, limit) => ask<Awaited<ReturnType<FoodPack['search']>>>({ method: 'search', query, limit }).catch(() => []),
    barcode: code => ask<Awaited<ReturnType<FoodPack['barcode']>>>({ method: 'barcode', code }).catch(() => null),
    async download(onProgress) {
      // Asks the browser not to clear the pack when space runs low. Refusal is fine.
      await navigator.storage?.persist?.().catch(() => false);
      await ask({ method: 'download' }, onProgress);
    },
    remove: () => ask<void>({ method: 'remove' }).catch(() => undefined),
  };
}
