// The builder and the phone must agree on every rule here: the index holds words in exactly this form.

const LETTERS = new Map(Object.entries({ ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ł: 'l', ı: 'i' }));

const PLURALS = new Map(Object.entries({ leaves: 'leaf', loaves: 'loaf', halves: 'half', knives: 'knife', calves: 'calf' }));

/** One spelling for words people and labels write in several ways. */
const SPELLINGS = new Map(Object.entries({
  yoghurt: 'yogurt', yogourt: 'yogurt', catsup: 'ketchup', doughnut: 'donut', omelette: 'omelet', chilli: 'chili', chile: 'chili',
  whiskey: 'whisky', whiski: 'whisky', mayo: 'mayonnaise', bbq: 'barbecue', barbeque: 'barbecue', veggi: 'vegetable', veg: 'vegetable',
  choc: 'chocolate', litre: 'liter', flavour: 'flavor', flavoured: 'flavored', colour: 'color', fibre: 'fiber', lite: 'light', expresso: 'espresso',
  tumeric: 'turmeric', humus: 'hummus', houmous: 'hummus', avo: 'avocado', parm: 'parmesan', mozz: 'mozzarella',
}));

const STOP_WORDS = new Set(['and', 'with', 'the', 'of', 'in', 'or', 'n', 'for', 'de']);

export function isStopWord(word: string): boolean {
  return STOP_WORDS.has(word);
}

export function plainText(text: string): string {
  let plain = text.toLowerCase();
  if (/[^\x20-\x7e]/.test(plain)) {
    plain = plain.normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[ßæœøđłı]/g, letter => LETTERS.get(letter)!);
  }
  // Reese's -> reeses, M&M's -> mms, but "mac & cheese" stays two words.
  return plain.replace(/['’‘`´]/g, '').replace(/(\p{L})&(?=\p{L})/gu, '$1').replace(/(\d),(?=\d{3})/g, '$1');
}

export function splitWords(plain: string): string[] {
  return plain.match(/\d+\.\d+|[\p{L}\p{N}]+/gu) ?? [];
}

/** Singular form, with final y and ie made alike so cookie, cookies, berry and berries each keep one form. */
export function stem(word: string): string {
  if (word.length < 3 || !/[a-z]$/.test(word)) return word;
  const known = PLURALS.get(word);
  if (known) return known;
  let base = word;
  if (word.length > 3 && /[^sui]s$/.test(word)) {
    base = word.slice(0, -1);
    if (/(?:ch|sh|ss|x|z|o)e$/.test(base) && base.length > 4) base = base.slice(0, -1);
  }
  if (base.length > 3 && /[^aeiou]ie$/.test(base)) base = base.slice(0, -1);
  else if (/[^aeiou]y$/.test(base)) base = `${base.slice(0, -1)}i`;
  return SPELLINGS.get(base) ?? base;
}

/** The searchable words of a name or brand, in order and without filler. */
export function indexWords(text: string): string[] {
  const words: string[] = [];
  for (const word of splitWords(plainText(text))) {
    if (!STOP_WORDS.has(word)) words.push(stem(word));
  }
  return words;
}

/** Stored spellings whose everyday short form starts with these letters: "vegg" leads to "vegetable". */
export function aliasesStarting(prefix: string): string[] {
  if (prefix.length < 3) return [];
  return [...new Set([...SPELLINGS].filter(([word]) => word.startsWith(prefix)).map(([, stored]) => stored))]
    .filter(word => !word.startsWith(prefix));
}
