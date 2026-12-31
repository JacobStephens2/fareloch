#!/usr/bin/env node
// A small static server for trying a pack: node scripts/food-pack/serve.mjs --pack folder [--port 4180] [--no-ranges]
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { bundle } from './bundle.mjs';

const TYPES = { '.json': 'application/json', '.wasm': 'application/wasm', '.txt': 'text/plain', '.js': 'text/javascript', '.png': 'image/png' };

const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Food pack</title>
<input id="q" placeholder="Search" autofocus><button id="d">Download</button><button id="r">Remove</button><p id="s"></p><ol id="l"></ol>
<script src="/food-pack.js"></script><script>
const pack = FarelochFoodPack.createFoodPack({ baseUrl: 'foods-pack/' }), $ = id => document.getElementById(id);
const status = async () => { $('s').textContent = JSON.stringify(await pack.status()); };
let latest = 0;
$('q').oninput = async () => { const mine = ++latest, at = performance.now(), foods = await pack.search($('q').value);
  if (mine !== latest) return;
  $('l').replaceChildren(...foods.map(f => Object.assign(document.createElement('li'), { textContent: f.name + ' | ' + (f.brand || '') + ' | ' + (f.per100.calories ?? 'not known') + ' kcal' })));
  $('s').textContent = Math.round(performance.now() - at) + ' ms'; };
$('d').onclick = () => pack.download((done, total) => { $('s').textContent = Math.round(done / total * 100) + '%'; }).then(status, e => { $('s').textContent = e.message; });
$('r').onclick = () => pack.remove().then(status);
status();
</script>`;

/** Records every request in `requests`, so the benchmark can count bytes. */
export async function serve({ folder, port = 0, ranges = true, offline = () => false, delay = 0 }) {
  const script = await bundle();
  const requests = [];
  const server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname));
    const send = (status, type, body) => { response.writeHead(status, { 'Content-Type': type }); response.end(body); };
    if (path === '/') return send(200, 'text/html', PAGE);
    if (path === '/food-pack.js') return send(200, 'text/javascript', script);
    if (offline()) return void request.socket.destroy();
    if (!path.startsWith('/foods-pack/')) return send(404, 'text/plain', 'Not found');
    const file = join(folder, path.slice('/foods-pack/'.length));
    let size;
    try {
      size = statSync(file).size;
    } catch {
      return send(404, 'text/plain', 'Not found');
    }
    const headers = { 'Content-Type': TYPES[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' };
    const range = ranges && /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
    const [start, end] = range ? [Number(range[1]), Math.min(size - 1, Number(range[2]))] : [0, size - 1];
    requests.push({ path, bytes: end - start + 1 });
    response.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1, ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
    setTimeout(() => createReadStream(file, { start, end }).pipe(response), delay);
  });
  await new Promise(done => server.listen(port, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}/`, requests, close: () => new Promise(done => { server.closeAllConnections(); server.close(done); }) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { pack: { type: 'string' }, port: { type: 'string', default: '4180' }, 'no-ranges': { type: 'boolean', default: false } } });
  const { url } = await serve({ folder: resolve(values.pack ?? '.'), port: Number(values.port), ranges: !values['no-ranges'] });
  console.log(url);
}
