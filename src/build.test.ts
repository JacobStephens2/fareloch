// @vitest-environment node
import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

it('builds web PWA and native assets without the test runner installed', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const stage = await mkdtemp(join(tmpdir(), 'fareloch-build-'));

  try {
    const configs = (await readdir(root)).filter(name => /^tsconfig.*\.json$/.test(name));
    for (const path of ['src', 'server/src', 'public', 'about', 'android', 'capacitor.config.ts', 'package.json', 'vite.config.ts', 'index.html', ...configs]) {
      await cp(join(root, path), join(stage, path), { recursive: true });
    }

    await mkdir(join(stage, 'public/foods-pack'), { recursive: true });
    await writeFile(join(stage, 'public/foods-pack/standalone.js'), '// a pack left in public for development');
    await mkdir(join(stage, 'node_modules'));
    for (const entry of await readdir(join(root, 'node_modules'))) {
      if (entry !== 'vitest') {
        await symlink(join(root, 'node_modules', entry), join(stage, 'node_modules', entry));
      }
    }
    expect(() => createRequire(join(stage, 'package.json')).resolve('vitest')).toThrow();

    const build = spawnSync('npm', ['run', 'build'], {
      cwd: stage,
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(build.error).toBeUndefined();
    expect(build.status, `${build.stdout}\n${build.stderr}`).toBe(0);
    expect(await readFile(join(stage, 'dist/index.html'), 'utf8')).toContain('manifest.webmanifest');
    expect(await readFile(join(stage, 'dist/index.html'), 'utf8')).not.toContain('registerSW.js');
    const serviceWorker = await readFile(join(stage, 'dist/sw.js'), 'utf8');
    const matchesApiCache: Array<(request: { url: URL }) => boolean> = [];
    const precached: string[] = [];
    const denied: RegExp[] = [];
    class WorkboxHandler {}
    runInNewContext(serviceWorker, {
      self: { define() {}, skipWaiting() {} },
      define: (_modules: string[], register: (workbox: object) => void) => register({
        clientsClaim() {},
        precacheAndRoute: (entries: { url: string }[]) => { precached.push(...entries.map(entry => entry.url)); },
        cleanupOutdatedCaches() {},
        createHandlerBoundToURL() {},
        registerRoute: (match: (request: { url: URL }) => boolean, _handler: unknown, method?: string) => {
          if (method === 'GET') matchesApiCache.push(match);
        },
        NavigationRoute: class { constructor(_handler: unknown, options: { denylist: RegExp[] }) { denied.push(...options.denylist); } },
        NetworkFirst: WorkboxHandler,
        ExpirationPlugin: WorkboxHandler,
      }),
    });
    const caches = (path: string) => matchesApiCache.some(match => match({ url: new URL(path, 'https://fareloch.test') }));
    for (const path of [
      '/api/foods/barcode/012345678905', '/api/foods/recent', '/api/foods/search?q=oats',
      '/api/meals/2026-11-04', '/api/auth/me', '/api/tokens', '/api/dashboard/2026-11-26', '/api/phase-presets',
    ]) {
      expect(caches(path), path).toBe(false);
    }
    // The Food pack is neither precached, cached as API data, nor answered with the app's page.
    expect(caches('/foods-pack/manifest.json')).toBe(false);
    expect(precached).toContain('index.html');
    expect(precached.filter(url => url.includes('foods-pack'))).toEqual([]);
    expect(denied.some(pattern => pattern.test('/foods-pack/manifest.json'))).toBe(true);

    const androidBuild = spawnSync('npm', ['run', 'build:android'], {
      cwd: stage,
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(androidBuild.error).toBeUndefined();
    expect(androidBuild.status, `${androidBuild.stdout}\n${androidBuild.stderr}`).toBe(0);
    for (const directory of ['dist', 'android/app/src/main/assets/public']) {
      const html = await readFile(join(stage, directory, 'index.html'), 'utf8');
      expect(html).not.toContain('registerSW.js');
      const entries = await readdir(join(stage, directory));
      expect(entries).toContain('sw.js');
      expect(entries).not.toContain('registerSW.js');
      expect(entries.some(name => name.startsWith('workbox-'))).toBe(false);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}, 150_000);
