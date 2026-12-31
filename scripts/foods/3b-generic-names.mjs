// Gives USDA's ordinary foods names people use, useful measures and a popularity, and drops repeats.
// usage: node 3b-generic-names.mjs <usda-generic.jsonl> <staples.txt> <out.jsonl>
import { readFileSync } from 'node:fs';
import { jsonLines, JsonlWriter } from './io.mjs';
import { round, verdict } from './nutrition.mjs';
import { everydayName, measureLabel } from './generic-text.mjs';

const [, , input, staplesPath, output] = process.argv;
const byName = new Map();
const foods = [];
for await (const f of jsonLines(input)) {
  foods.push(f);
  const list = byName.get(f.name);
  if (list) list.push(f); else byName.set(f.name, [f]);
}
const complete = (f) => { const v = verdict(f.n); return v === 'ok' || v === 'inconsistent'; }; // USDA uses exact energy factors
const POPULARITY = { 1: 3000, 2: 2000, 3: 1200 };
const TYPE_POPULARITY = { 'Survey (FNDDS)': 12, 'SR Legacy': 6, Foundation: 8 };

function measures(f, extra = []) {
  const seen = new Set();
  const out = [];
  for (const [label, g] of [...extra, ...f.m.map((m) => [measureLabel(m.label), m.g])]) {
    if (!label || !(g > 0) || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push([label, round(g, 1)]);
  }
  return out;
}

function record(f, name, pop, usual) {
  const m = measures(f, usual?.extra);
  const typical = f.m.find((x) => /^Quantity not specified$/i.test(x.label))?.g;
  const pick = usual
    ? m.find(([l]) => l.toLowerCase() === usual.text) ?? m.find(([l]) => l.toLowerCase().includes(usual.text))
    : m.find(([, g]) => typical && Math.abs(g - typical) < 0.5) ?? m.find(([l]) => /\bmedium\b/.test(l)) ?? m[0];
  const n = f.n;
  return {
    code: null, name, brand: null, sv: pick?.[1] ?? null, su: 'g', sl: pick?.[0] ?? null,
    n: [round(n.kcal, 1), round(n.carbs, 2), round(n.protein, 2), round(n.fat, 2), round(n.fibre, 2), round(n.sugar, 2)],
    src: 'usda', id: String(f.id), ck: null, pop, m: m.slice(0, 12), ...(n.alcohol > 0 ? { alc: round(n.alcohol, 1) } : {}),
  };
}

const out = new JsonlWriter(output);
const used = new Set();
const names = new Set();
let staples = 0;
const problems = [];
for (const line of readFileSync(staplesPath, 'utf8').split('\n')) {
  if (!line.trim() || line.startsWith('#')) continue;
  const [name, description, tier, usual, more] = line.split('|').map((x) => x.trim());
  const options = (byName.get(description) ?? []).filter(complete).sort((a, b) => b.m.length - a.m.length);
  if (!options.length) { problems.push(`no complete food called "${description}"`); continue; }
  const extra = (more ?? '').split(';').filter(Boolean).map((x) => { const [l, g] = x.split('='); return [l.trim(), Number(g)]; });
  const text = measureLabel(usual, true).toLowerCase();
  const r = record(options[0], name, POPULARITY[tier], { text, extra });
  if (!r.sl) problems.push(`${name}: no measure "${text}" in ${r.m.map(([l]) => l).join(' / ')}`);
  await out.write(r);
  for (const f of byName.get(description)) used.add(f.id);
  names.add(name.toLowerCase());
  staples++;
}
let others = 0;
const order = { 'SR Legacy': 0, 'Survey (FNDDS)': 1, Foundation: 2 };
for (const f of foods.sort((a, b) => order[a.type] - order[b.type])) {
  if (used.has(f.id) || !complete(f)) continue;
  const name = everydayName(f.name);
  if (!name || names.has(name.toLowerCase())) continue;
  names.add(name.toLowerCase());
  const plainness = Math.max(0, 4 - (name.match(/,/g) ?? []).length);
  await out.write(record(f, name, TYPE_POPULARITY[f.type] + 2 * plainness));
  others++;
}
await out.close();
console.log(JSON.stringify({ staples, others, problems }, null, 1));
