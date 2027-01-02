import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFoodPack } from './index';

afterEach(() => vi.unstubAllGlobals());

describe('createFoodPack', () => {
  it('fetches nothing until asked, then runs on the page where workers do not exist', async () => {
    const fetch = vi.fn(async (_url: string) => new Response('Not found', { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    const pack = createFoodPack({ baseUrl: '/foods-pack' });
    expect(fetch).not.toHaveBeenCalled();
    expect(await pack.search('banana')).toEqual([]);
    expect(await pack.barcode('0028400071888')).toBeNull();
    expect(await pack.status()).toEqual({ state: 'absent' });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([new URL('/foods-pack/manifest.json', document.baseURI).href]);
    await expect(pack.download()).rejects.toMatchObject({ name: 'FoodPackError', code: 'absent' });
    await pack.remove();
  });

  it('moves open questions to the page when the worker fails', async () => {
    vi.stubGlobal('fetch', async () => new Response('Not found', { status: 404 }));
    const terminate = vi.fn();
    class BrokenWorker {
      onerror?: (event: Partial<ErrorEvent>) => void;
      terminate = terminate;
      postMessage() { setTimeout(() => this.onerror?.({})); }
    }
    vi.stubGlobal('Worker', BrokenWorker);
    const pack = createFoodPack({ baseUrl: '/foods-pack/' });
    expect(await Promise.all([pack.search('banana'), pack.status()])).toEqual([[], { state: 'absent' }]);
    expect(terminate).toHaveBeenCalled();
  });
});
