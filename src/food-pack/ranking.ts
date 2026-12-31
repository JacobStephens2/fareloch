// Scores are small whole numbers, so the builder and the phone always agree.

/**
 * What a posting says about its word in that food; one byte each. A name splits at its commas: "Rice, brown, cooked"
 * is headed by rice, and brown and cooked only qualify it. "Rice pudding" is headed by both words.
 */
export const FLAG = { shape: 15, inName: 16, first: 32, last: 64, inHead: 128 } as const;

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
  heading: 1, qualifying: 1 << 4, brand: 1 << 8, first: 1 << 12, last: 1 << 13, shapeShift: 14, cost: 1 << 18,
} as const;

export function scoreHit(hit: number, tierBonus: number): number {
  const heading = hit & 15;
  const qualifying = (hit >> 4) & 15;
  const brandOnly = (hit >> 8) & 15;
  const [headWords, restWords] = SHAPES[(hit >> HIT.shapeShift) & 15];
  let score = tierBonus - EXTRA_WORD_PENALTY[Math.ceil(Math.max(0, headWords - heading))]
    - 4 * Math.max(0, restWords - qualifying) - 3 * qualifying - (hit >>> 18) * 9;
  if (hit & HIT.first) score += 10;
  if (hit & HIT.last) score += 8;
  // A word found only in the brand is fine beside a match in the name, and weak alone.
  if (!heading && !qualifying) score -= 14;
  else score += Math.min(brandOnly, 2) * 6;
  return score;
}
