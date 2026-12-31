// The baseline census of 31 Dec 2026 (19.2% / 17.2% / 12.7% wrong or empty), run on any food file.
// Every US barcode in the Open Food Facts export is looked up; one that is absent counts as empty.
// usage: node census.mjs <off.jsonl> [foods.jsonl]   without foods.jsonl: the old way, unrepaired
import { jsonLines } from './io.mjs';
import { normaliseGtin } from './gtin.mjs';
import { energyAgrees, mayHoldSugarAlcohols, num, verdict } from './nutrition.mjs';
import { isNonFood } from './text.mjs';

/** Same rules as the baseline. `n` is per 100 g, null when not known. Returns 'empty', 'wrong' or 'ok'. */
export function answer(n, servingSize) {
  const four = [n.kcal, n.carbs, n.protein, n.fat];
  if (four.some((v) => v === null || v === undefined)) return 'empty';
  if (four.some((v) => v < 0) || n.carbs > 100.5 || n.protein > 100.5 || n.fat > 100.5) return 'wrong';
  if (n.carbs + n.protein + n.fat > 105 || n.kcal > 902) return 'wrong';
  const size = servingSize > 0 ? servingSize : 100;
  const f = size / 100;
  const s = { kcal: n.kcal * f, carbs: n.carbs * f, protein: n.protein * f, fat: n.fat * f, fibre: (n.fibre ?? 0) * f, polyols: (n.polyols ?? 0) * f, alcohol: (n.alcohol ?? 0) * f };
  if (!energyAgrees(s, 25, 0.2)) return 'wrong';
  if (s.carbs + s.protein + s.fat > size * 1.05 + 1 || s.kcal > 9.02 * size + 5) return 'wrong';
  return 'ok';
}

/** `answer`, with calories that sugar alcohols explain told apart from other 'wrong' ones. */
const judge = (n, size, name) => {
  const a = answer(n, size);
  return a === 'wrong' && mayHoldSugarAlcohols(n, name) && verdict({ ...n, sweetened: true }) === 'ok' ? 'sugar alcohols' : a;
};

async function main([offPath, foodsPath]) {
  const answers = foodsPath ? new Map() : null;
  if (answers) {
    for await (const f of jsonLines(foodsPath)) {
      if (f.src === 'usda' && !f.code) continue;
      const [kcal, carbs, protein, fat, fibre] = f.n;
      const a = judge({ kcal, carbs, protein, fat, fibre, sugar: f.n[5], polyols: f.pol, alcohol: f.alc }, f.sv, f.name);
      answers.set(f.code ?? normaliseGtin(f.id) ?? f.id, a === 'ok' ? (f.est ? 'estimate' : f.ck ?? 'ok') : a);
    }
  }
  const make = () => ({ all: {}, scans: {}, popular: {} });
  const every = make();
  const foods = make();
  const add = (t, a, w) => {
    t.all[a] = (t.all[a] ?? 0) + 1;
    if (w) t.scans[a] = (t.scans[a] ?? 0) + w;
    if (w >= 5) t.popular[a] = (t.popular[a] ?? 0) + 1;
  };
  const NONE = { kcal: null, carbs: null, protein: null, fat: null };
  for await (const o of jsonLines(offPath)) {
    const w = o.scans ?? 0;
    const a = answers ? answers.get(normaliseGtin(o.code)) ?? 'empty' : judge({ ...NONE, ...o.n }, num(o.servingQ), o.name);
    add(every, a, w);
    if (!isNonFood(o.name, o.cats, o.brands)) add(foods, a, w);
  }
  const table = (t) => Object.fromEntries(Object.entries(t).map(([k, c]) => {
    const total = Object.values(c).reduce((x, y) => x + y, 0);
    const pc = (v) => `${((100 * (v ?? 0)) / total).toFixed(2)}%`;
    return [k, { total, 'wrong or empty': pc((c.empty ?? 0) + (c.wrong ?? 0) + (c['sugar alcohols'] ?? 0)), 'same, sugar alcohols not counted as wrong': pc((c.empty ?? 0) + (c.wrong ?? 0)), 'same, estimates counted as empty': pc((c.empty ?? 0) + (c.wrong ?? 0) + (c['sugar alcohols'] ?? 0) + (c.estimate ?? 0)), ...Object.fromEntries(Object.entries(c).map(([n, v]) => [n, pc(v)])) }];
  }));
  console.log(JSON.stringify({ 'every US barcode': table(every), 'without things that are not food': table(foods) }, null, 1));
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.argv.slice(2));
