import { aliasesStarting, isStopWord, plainText, splitWords, stem } from './text.ts';
import { firstAtLeast, type QueryWord } from './word-index.ts';

/** Common words with a rough size (log2 of how many foods hold them). */
export interface SpellingList {
  words: string[];
  weights: Uint8Array;
  /** Words of ordinary foods and of known brands, which are spelled as meant. */
  trusted: Uint8Array;
  /** Words with a doubled letter, by their form without it. */
  undoubled: Map<string, string[]>;
}

const undouble = (word: string) => word.replace(/(.)\1+/g, '$1');

/** Each word comes with one byte: its size, and the top bit when it is trusted. */
export function spellingList(words: string[], marks: Uint8Array): SpellingList {
  const undoubled = new Map<string, string[]>();
  for (const word of words) {
    const single = undouble(word);
    if (single === word || word.length < 5) continue;
    const others = undoubled.get(single);
    if (others) others.push(word);
    else undoubled.set(single, [word]);
  }
  return { words, weights: marks.map(mark => mark & 127), trusted: marks.map(mark => mark >> 7), undoubled };
}

/** `slip` is a guess beside a word that may be meant; `misspelt` is the typed word once it is clearly wrong. */
const COST = { part: 3, slip: 6, misspelt: 3 } as const;
const MAX_WORDS = 10;

export interface Query {
  words: QueryWord[];
  /** What was typed for each word, before the singular form is taken. */
  typed: string[];
  /** Rewritten queries to try, `instead` of the typed one when that holds a clear misspelling. */
  corrections(spelling: SpellingList, sizes: number[], satisfied: boolean): Iterable<{ words: QueryWord[]; instead?: boolean }>;
  /** The query with one word left out, the least useful word first. */
  withoutOne(sizes: number[]): Iterable<QueryWord[]>;
}

export function parseQuery(text: string): Query {
  const all = splitWords(plainText(text.slice(0, 200)));
  const kept = all.filter(word => !isStopWord(word));
  // "in" alone may be the start of "instant"; after other words it is filler.
  const typed = [...new Set(kept.length ? kept : all.slice(-1))].slice(0, MAX_WORDS);
  const words = typed.map((word, i) => queryWord(word, i === typed.length - 1));
  return {
    words,
    typed,
    *corrections(spelling, sizes, satisfied) {
      let instead = false;
      const fixed = typed.map((word, i) => {
        const { clear, guesses } = spellingFixes(word, i === typed.length - 1, spelling, sizes[i]);
        if (clear.length) {
          instead = true;
          return [...clear, ...words[i].map(form => ({ ...form, cost: form.cost + COST.misspelt }))];
        }
        return guesses.length ? [...words[i], ...guesses] : words[i];
      });
      if (fixed.some((word, i) => word !== words[i])) yield { words: fixed, instead };
      if (satisfied) return;
      for (const other of regrouped(typed, spelling)) yield { words: other };
      if (typed.length > 1) yield { words: typed.map((word, i) => i < typed.length - 1 && word.length > 2 ? queryWord(word, true) : fixed[i]) };
    },
    *withoutOne(sizes) {
      const order = typed.map((_, i) => i).sort((a, b) => sizes[a] - sizes[b]);
      for (const leave of order) yield words.filter((_, i) => i !== leave);
    },
  };
}

function queryWord(word: string, prefix: boolean): QueryWord {
  const exact = stem(word);
  const forms: QueryWord = [{ word: exact, prefix: false, cost: 0 }];
  if (prefix) forms.push({ word, prefix: true, cost: COST.part });
  for (const alias of aliasesStarting(word)) forms.push({ word: alias, prefix: false, cost: COST.part });
  return forms;
}

/** "peanutbutter" to "peanut butter", and "pop tarts" to "poptarts". */
function* regrouped(typed: string[], { words }: SpellingList): Iterable<QueryWord[]> {
  const known = (word: string) => words[firstAtLeast(words, word)] === word;
  const starts = (word: string) => words[firstAtLeast(words, word)]?.startsWith(word) ?? false;
  for (let i = 0; i < typed.length; i++) {
    const last = i === typed.length - 1;
    for (let cut = 2; cut <= typed[i].length - 2; cut++) {
      const left = typed[i].slice(0, cut);
      const right = typed[i].slice(cut);
      if (!known(stem(left)) || !(known(stem(right)) || (last && starts(right)))) continue;
      yield [...typed.slice(0, i), left, right, ...typed.slice(i + 1)]
        .map((word, at, list) => queryWord(word, at === list.length - 1));
    }
    if (last) continue;
    const joined = typed[i] + typed[i + 1];
    if (known(stem(joined)) || (i + 1 === typed.length - 1 && starts(joined))) {
      yield [...typed.slice(0, i), joined, ...typed.slice(i + 2)].map((word, at, list) => queryWord(word, at === list.length - 1));
    }
  }
}

/** From this many foods on, a word is in use and not just somebody's slip. */
const IN_USE = 5;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz';

/**
 * Common words one slip away: a letter missing, added, wrong, or two swapped. Doubled letters are the usual trouble
 * (brocolli, cinammon), so any number of those counts as one slip.
 */
function spellingFixes(typed: string, last: boolean, { words, weights, trusted, undoubled }: SpellingList, size: number): { clear: QueryWord; guesses: QueryWord } {
  if (typed.length < 4 || !/^[a-z]+$/.test(typed)) return { clear: [], guesses: [] };
  const word = stem(typed);
  const found = new Map<string, number>();
  const consider = (candidate: string) => {
    let at = firstAtLeast(words, candidate);
    if (words[at] === candidate) found.set(candidate, weights[at]);
    if (!last || candidate.length < 4 || size >= IN_USE) return;
    for (let left = 40; left > 0 && words[at]?.startsWith(candidate); left--, at++) {
      if ((found.get(words[at]) ?? -1) < weights[at] - 1) found.set(words[at], weights[at] - 1);
    }
  };
  for (const base of new Set([word, typed])) {
    for (let i = 0; i <= base.length; i++) {
      const start = base.slice(0, i);
      const rest = base.slice(i);
      if (rest) consider(start + rest.slice(1));
      if (rest.length > 1) consider(start + rest[1] + rest[0] + rest.slice(2));
      for (const letter of ALPHABET) {
        if (rest) consider(start + letter + rest.slice(1));
        consider(start + letter + rest);
      }
    }
  }
  for (const candidate of undoubled.get(undouble(word)) ?? []) consider(candidate);
  consider(undouble(word));
  found.delete(word);
  const at = firstAtLeast(words, word);
  const known = words[at] === word ? weights[at] : Math.log2(Math.max(size, 1));
  let meant = words[at] === word && trusted[at] === 1;
  if (last) for (let i = firstAtLeast(words, typed); !meant && words[i]?.startsWith(typed); i++) meant = trusted[i] === 1 && weights[i] >= known;
  // A brand may be one letter off a common word: Goodles are not noodles. Nor is hake a shake; slips rarely come first.
  if (meant && size >= IN_USE) return { clear: [], guesses: [] };
  const others = [...found]
    .filter(([candidate]) => !(last && candidate.startsWith(typed)) && (size < IN_USE || candidate[0] === word[0]))
    .sort((a, b) => b[1] - a[1]);
  // Products repeat common misspellings, so finding some proves little. The right spelling is one that ordinary foods
  // or a brand use, and many times as often: 6 times when only doubled letters differ, else 16.
  const clear = meant ? [] : others.filter(([candidate, weight]) => trusted[firstAtLeast(words, candidate)] &&
    (!size || weight >= known + (undouble(candidate) === undouble(word) ? 2.6 : 4)));
  const form = (cost: number) => ([candidate]: [string, number]) => ({ word: candidate, prefix: false, cost });
  if (clear.length) return { clear: clear.slice(0, 3).map(form(0)), guesses: [] };
  return { clear: [], guesses: others.filter(([, weight]) => !size || weight >= known + 4).slice(0, 4).map(form(size ? COST.slip : COST.misspelt)) };
}
