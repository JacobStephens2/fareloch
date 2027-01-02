// Scores are small whole numbers, so the builder and the phone always agree.

/** The first tiers hold plain foods; products come after them. */
export const PLAIN_TIERS = 2;

/**
 * What a posting says about its word in that food; one byte each. A name splits at its commas: "Rice, brown, cooked"
 * is headed by rice, and brown and cooked only qualify it. "Rice pudding" is headed by both words.
 */
export const FLAG = { shape: 15, first: 32, last: 64, place: 144 } as const;

/**
 * Where the word stands. `brand`: the food's brand, and not in its name. `named`: the brand, repeated in the name.
 * `qualifying` also covers a brand word on another company's food, such as an ice cream with Oreo in it.
 */
export const PLACE = { brand: 0, qualifying: 16, named: 128, heading: 144 } as const;

/** Name shapes: [words heading the name, words qualifying it]. The last also marks a repeat of a better food. */
const SHAPES: [heading: number, qualifying: number][] = [
  [1, 0], [1, 1], [1, 2], [1, 3], [2, 0], [2, 1], [2, 2], [3, 0], [3, 1], [4, 0], [4, 1], [5, 0], [6, 0], [7.5, 0], [10, 0], [14, 0],
];
export const REPEAT_SHAPE = 15;

export function shapeOf(heading: number, qualifying: number): number {
  const words = Math.max(1, heading);
  if (words >= 12) return 14;
  let best = 0;
  SHAPES.forEach(([head, rest], i) => {
    if (i !== REPEAT_SHAPE && head <= words && (head < SHAPES[best][0] ? false : head > SHAPES[best][0] || rest <= qualifying)) best = i;
  });
  return best;
}

/** What a heading word left out of the query costs, by how many. */
const EXTRA_WORD_PENALTY = [0, 13, 22, 29, 34, 38, 42, 45, 48, 50, 52, 54, 56, 58, 60];

// A match gathers these fields in one 32-bit number.
export const HIT = {
  heading: 1, qualifying: 1 << 4, brand: 1 << 8, first: 1 << 12, last: 1 << 13, shapeShift: 14, cost: 1 << 18, named: 1 << 24,
} as const;

export function scoreHit(hit: number, tierBonus: number): number {
  const heading = hit & 15;
  const qualifying = (hit >> 4) & 15;
  const named = (hit >>> 24) & 15;
  const brand = ((hit >> 8) & 15) + named;
  const [headWords, restWords] = SHAPES[(hit >> HIT.shapeShift) & 15];
  const extra = EXTRA_WORD_PENALTY[Math.ceil(Math.max(0, headWords - heading))];
  let score = tierBonus - 4 * Math.max(0, restWords - qualifying) - 3 * qualifying - ((hit >> 18) & 63) * 9;
  if (hit & HIT.first) score += 10;
  if (hit & HIT.last) score += 8;
  if (heading) score += Math.min(brand, 2) * 6 - extra;
  // For a brand alone, any of its products will do, however long the name.
  else if (brand) score += (named ? 9 : 5) + 8 * Math.min(brand - 1, 2) - Math.min(extra, 13);
  else score -= 14 + extra;
  return score;
}
