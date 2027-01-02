import { FoodPackEngine } from './engine.ts';
import type { WorkerReply, WorkerRequest } from './index.ts';
import { FoodPackError } from './types.ts';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerReply): void;
};
let engine: FoodPackEngine;

async function answer(request: Exclude<WorkerRequest, { method: 'start' }>): Promise<unknown> {
  switch (request.method) {
    case 'status': return engine.status();
    case 'search': return engine.search(request.query, request.limit);
    case 'barcode': return engine.barcode(request.code);
    case 'download': return engine.download((done, total) => scope.postMessage({ id: request.id, progress: [done, total] }));
    case 'remove': return engine.remove();
  }
}

scope.onmessage = ({ data }) => {
  if (data.method === 'start') {
    engine = new FoodPackEngine({ baseUrl: data.baseUrl, storageName: data.storageName });
    return;
  }
  answer(data).then(
    result => scope.postMessage({ id: data.id, result }),
    error => scope.postMessage({
      id: data.id,
      error: { code: error instanceof FoodPackError ? error.code : 'network', message: String(error?.message ?? error) },
    }),
  );
};
