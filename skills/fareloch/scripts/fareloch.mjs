import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

function fail(message) {
  console.error(message);
  process.exit(1);
}

const [method, path, ...options] = process.argv.slice(2);
const withJson = options[0] === '--json';
if (withJson) options.shift();
const write = method !== 'GET' && path !== '/nutrition/preview';
if (!['GET', 'PUT', 'POST', 'DELETE'].includes(method) || !path ||
    (withJson && !['POST', 'PUT'].includes(method)) ||
    (options.length && (!write || options.length !== 2 || options[0] !== '--key' || !/^[!-~]{1,128}$/.test(options[1])))) {
  fail('Usage: node fareloch.mjs METHOD /path [--json (read stdin)] [--key RETRY_KEY]');
}

// Only the owner configures the deployment. Arguments may select a tracking route, never a host.
const base = URL.parse(process.env.FARELOCH_API_BASE ?? 'https://fareloch.app/api');
const local = base?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
if (!base || (!local && base.protocol !== 'https:') || base.username || base.password ||
    !/^\/api\/?$/.test(base.pathname) || base.search || base.hash) {
  fail('FARELOCH_API_BASE must be a trusted HTTPS origin followed by /api (HTTP allowed on loopback).');
}
if (!/^\/(?:auth\/me|nutrition\/preview|(?:dashboard|foods|meals|recipes|weight|workout-days|daily-checks|phase-presets)(?:\/[\w-]+)*)(?:\?[^#\s]*)?$/.test(path)) {
  fail('Use a Fareloch tracking path relative to /api. URL-encode query values.');
}
const token = process.env.FARELOCH_API_TOKEN || process.env.FARELOCH_TOKEN;
if (!token) fail('Set FARELOCH_API_TOKEN or FARELOCH_TOKEN in the agent secret store before using Fareloch.');

const headers = { Authorization: 'Bearer ' + token };
let body;
if (withJson) {
  body = readFileSync(0, 'utf8').trim();
  try {
    JSON.parse(body);
  } catch {
    fail('Expected valid JSON on stdin.');
  }
  headers['Content-Type'] = 'application/json';
}
if (write) {
  headers['Idempotency-Key'] = options[1] ?? randomUUID();
  console.error('Idempotency-Key: ' + headers['Idempotency-Key']);
}

try {
  const response = await fetch(base.origin + '/api' + path, {
    method, headers, body, redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  const result = await response.text();
  if (!response.ok) {
    const delay = response.headers.get('retry-after');
    fail(`Fareloch HTTP ${response.status}${delay ? ' • Retry-After: ' + delay : ''}\n${result}`);
  }
  process.stdout.write(result);
} catch {
  fail('Fareloch request failed. Check the connection and configured host. A submitted write may have succeeded.');
}
