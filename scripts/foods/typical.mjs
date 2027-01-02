// Typical values for a food without usable numbers, taken from other products with the same brand
// and name, the same name, or the same narrow category (honey, plain water, avocados). Used only
// when nearly all of them agree, and always marked as an estimate. Whatever numbers the food does
// have must match: a lone sibling that matches them is right 93% of the time, one that does not
// 17-60%, and one with nothing to compare 70%, so that last kind is left out.
const KINDS = {
  b: { text: 'same brand and name', need: 1, share: 1, rel: 0.05 }, // the same product in another size: all must agree
  n: { text: 'same name', need: 5, share: 0.85 },
  c: { text: 'same category', need: 15, share: 0.9 },
};
const near = (a, b, rel, abs) => Math.abs(a - b) <= Math.max(abs, rel * Math.max(a, b));
const agrees = (a, b, rel = 0.12) => near(a[0], b[0], Math.min(rel, 0.1), 6) && [1, 2, 3].every((i) => near(a[i], b[i], rel, rel < 0.1 ? 0.8 : 1.5));
const median = (list) => { const s = [...list].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const middle = (rows) => [0, 1, 2, 3, 4, 5].map((i) => { const v = rows.map((r) => r[i]).filter((x) => x !== null); return v.length > rows.length / 2 ? median(v) : null; });

/** How many of the food's own numbers are known (and not 0), and how many of them differ from `hit`. */
export function compareOwn(n, hit) {
  let known = 0;
  let off = 0;
  ['kcal', 'carbs', 'protein', 'fat'].forEach((k, i) => {
    if (!(n?.[k] > 0)) return;
    known++;
    if (Math.abs(n[k] - hit[i]) > Math.max(i === 0 ? 10 : 1.5, 0.1 * hit[i])) off++;
  });
  return { known, off };
}

export class Typical {
  #keyOf;
  #groups = new Map();
  constructor(nameKey) { this.#keyOf = nameKey; }

  #keys(r) {
    const bare = r.name ? this.#keyOf(r.name, r.brand) : '';
    const brand = r.brand ? this.#keyOf(r.brand) : '';
    const keys = [];
    if (brand && bare) keys.push(`b|${brand}|${bare}`);
    if (bare) keys.push(`n|${bare}`);
    if (r.cat) keys.push(`c|${r.cat.toLowerCase().replace(/^\w\w:/, '').replace(/-/g, ' ')}`);
    return keys;
  }

  want(r) { for (const k of this.#keys(r)) if (!this.#groups.has(k)) this.#groups.set(k, []); }

  learn(r) {
    const row = [r.n.kcal, r.n.carbs, r.n.protein, r.n.fat, r.n.fibre ?? null, r.n.sugar ?? null];
    for (const k of this.#keys(r)) {
      const g = this.#groups.get(k);
      if (g && g.length < 400) g.push(row);
    }
  }

  static decide(rows, kind) {
    const { need, share, rel } = KINDS[kind];
    if (rows.length < need) return null;
    const mid = middle(rows);
    return rows.filter((x) => agrees(x, mid, rel)).length >= share * rows.length ? mid : null;
  }

  find(r) {
    for (const k of this.#keys(r)) {
      const rows = this.#groups.get(k);
      if (!rows) continue;
      const hit = Typical.decide(rows, k[0]);
      const own = hit ? compareOwn(r.n, hit) : null;
      if (hit && own.off <= (own.known === 4 ? 1 : 0) && (rows.length > 1 || own.known > 0)) {
        const [kcal, carbs, protein, fat, fibre, sugar] = hit;
        return { n: { kcal, carbs, protein, fat, fibre, sugar }, why: `${KINDS[k[0]].text}, ${rows.length} products` };
      }
    }
    return null;
  }

  /** Leave-one-out test on products whose numbers are known: how often would the rule be right? */
  check() {
    const out = {};
    for (const [k, rows] of this.#groups) {
      const kind = KINDS[k[0]].text;
      const c = (out[kind] ??= { groups: 0, tested: 0, right: 0 });
      let used = false;
      for (let i = 0; i < Math.min(rows.length, 30); i++) {
        const others = rows.filter((_, j) => j !== i);
        const hit = Typical.decide(others, k[0]);
        if (!hit) continue;
        used = true;
        c.tested++;
        if (agrees(rows[i], hit)) c.right++;
      }
      if (used) c.groups++;
    }
    return out;
  }
}

/** Usual calories of a plain name ("greek yogurt"), to notice products that do not match theirs. */
export class UsualCalories {
  #names = new Map();
  learn(key, kcal) {
    if (!key) return;
    const list = this.#names.get(key);
    if (!list) this.#names.set(key, [kcal]);
    else if (list.length < 101) list.push(kcal);
  }

  /** True when most products of this name agree on their calories and this one is far away from them. */
  isOdd(key, kcal) {
    const list = this.#names.get(key);
    if (!list || list.length < 5) return false;
    const mid = median(list);
    if (list.filter((x) => near(x, mid, 0.25, 20)).length < 0.7 * list.length) return false;
    return Math.abs(kcal - mid) > Math.max(40, 0.4 * mid);
  }
}
