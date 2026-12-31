// Recovers a missing serving size from the numbers themselves. People type "180 kcal, 9 g fat per
// 34 g"; Open Food Facts keeps 529.411764… and 26.470588…, and often loses the 34. Only a few
// weights turn all the numbers back into ones a US label can print. Among those, the one most usual
// for foods with such a name wins (28 g for nuts, 240 ml for drinks), if it wins clearly.

const whole = (v, step) => Math.abs(v - Math.round(v / step) * step) < 2e-4 + v * 2e-7;

function printable(n, size) {
  const f = size / 100;
  const kcal = n.kcal * f;
  if (!whole(kcal, kcal > 50.5 ? 10 : 5)) return false;
  for (const k of ['carbs', 'protein', 'fat', 'fibre', 'sugar']) {
    if (!(n[k] > 0)) continue;
    const v = n[k] * f;
    if (!whole(v, v < 5 ? 0.5 : 1)) return false;
  }
  return true;
}

const PRIOR = 20;

export class ServingSizes {
  #common = new Map();
  #total = 0;
  #byWord = new Map();

  /** Learns how common a serving size is, over all and for foods with these words in their name. */
  learn(size, words) {
    if (!(size >= 5 && size <= 600)) return;
    const s = Math.round(size * 10) / 10;
    this.#common.set(s, (this.#common.get(s) ?? 0) + 1);
    this.#total++;
    for (const w of new Set(words)) {
      let m = this.#byWord.get(w);
      if (!m) this.#byWord.set(w, (m = { total: 0, sizes: new Map() }));
      m.total++;
      m.sizes.set(s, (m.sizes.get(s) ?? 0) + 1);
    }
  }

  /** { size, sure } or null; `sure` is how probable this weight is among all that fit the numbers. */
  guess(n, words) {
    if (!(n.kcal > 0)) return null;
    const long = ['kcal', 'carbs', 'protein', 'fat'].filter((k) => n[k] > 0 && String(n[k]).length >= 9).length;
    if (long < 2) return null; // rounded or whole numbers carry no trace of a serving
    const about = [...new Set(words)].map((w) => this.#byWord.get(w)).filter((m) => m && m.total >= 20);
    const found = [];
    for (const [size, count] of this.#common) {
      if (count < 5 || !printable(n, size)) continue;
      const p = count / this.#total;
      let score = Math.log(p);
      for (const m of about) score += Math.log(((m.sizes.get(size) ?? 0) + PRIOR * p) / (m.total + PRIOR) / p) / Math.sqrt(about.length);
      found.push([size, score]);
    }
    if (!found.length) return null;
    found.sort((a, b) => b[1] - a[1]);
    const top = found[0];
    // Weights within a tenth of the best one are the same answer.
    const near = found.filter(([s]) => Math.abs(s - top[0]) <= 0.1 * top[0]);
    const mass = (list) => list.reduce((t, [, x]) => t + Math.exp(x - top[1]), 0);
    return { size: top[0], sure: mass(near) / mass(found) };
  }
}
