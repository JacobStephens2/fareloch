// Names, brands and serving labels made fit for people to read.

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', '#39': "'", '#039': "'", eacute: 'é', reg: '', trade: '' };
export function plain(text) {
  let s = String(text ?? '');
  for (let i = 0; i < 2 && s.includes('&'); i++) s = s.replace(/&(#?\w{2,6});/g, (m, e) => ENTITIES[e.toLowerCase()] ?? m);
  return s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/g, ' ').replace(/[®™©]/g, '').replace(/\s+/g, ' ').trim();
}

const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'de', 'en', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with', 'w/', 'la', 'le', 'del', 'y', 'n']);
const KEEP = new Set(['BBQ', 'USA', 'US', 'UK', 'NY', 'BLT', 'MCT', 'BCAA', 'EAA', 'DHA', 'EPA', 'XL', 'XXL', 'II', 'III', 'IV', 'IPA', 'RTD', 'GF', 'PB', 'PB&J', 'TGI', 'IGA', 'HEB', 'H-E-B', 'KFC', 'M&M', 'A1', 'V8', 'B12', 'GMO', 'CBD', 'C4', 'IQ', 'ZBAR', 'RX', 'RXBAR', 'KIND', 'BPI', 'GNC', 'MRE', 'AHA', 'A&W', 'RC', 'JIF', 'GU']);

// Words shouted inside an otherwise normal name: "organic GREEK YOGURT plain".
const calm = (text) => text.replace(/(?<![\p{L}\p{N}&'’-])\p{Lu}{5,}(?![\p{L}\p{N}&'’-])/gu, (w) => (KEEP.has(w) || !/[AEIOUY]/.test(w) ? w : w[0] + w.slice(1).toLowerCase()));

const capital = (w) => w.replace(/^([^\p{L}\p{N}]*)(\p{L})/u, (m, p, c) => p + c.toUpperCase());

/** "HONEY & OATS, 12 OZ" -> "Honey & Oats, 12 oz". Text that already has small letters is left alone. */
export function uncapitalise(text) {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length < 2) return text;
  const upper = letters.replace(/[^\p{Lu}]/gu, '').length;
  if (upper / letters.length < 0.8) return calm(/^\p{Ll}/u.test(text) && !/^\p{Ll}+\p{Lu}/u.test(text) ? capital(text) : text);
  return text.split(' ').map((word, i) => {
    const bare = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (KEEP.has(bare.toUpperCase())) return word;
    const low = word.toLowerCase();
    if (/^\d+([.,]\d+)?(oz|g|kg|lb|lbs|ml|l|ct|pk)?$/.test(low) || /^(oz|lb|lbs|fl|ct|ml)[.,]?$/.test(low)) return low;
    if (i > 0 && SMALL.has(low)) return low;
    return low.split(/([-/(])/).map((p) => capital(p)).join('').replace(/^Mc(\p{Ll})/u, (m, c) => `Mc${c.toUpperCase()}`);
  }).join(' ');
}

const wordsOf = (s) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Name for a product, or null when the text is no name (empty, a barcode, one letter). */
export function cleanName(raw) {
  let s = plain(raw).replace(/^["'\s,;:.*-]+|["\s,;:*-]+$/g, '').replace(/\s+([,;.])/g, '$1');
  if (!s || !/\p{L}{2}/u.test(s)) return null;
  if (/^\d{8,14}$/.test(s.split(' ')[0])) s = s.replace(/^\d+\s*/, '');
  if (/^(null|undefined|unknown|n\/?a|test|xxx+|no name|product|en:null|none)$/i.test(s)) return null;
  // USDA repeats the flavour after the last comma: "BLACK LENTILS, BLACK".
  const parts = s.split(/,\s*/);
  while (parts.length > 1) {
    const last = wordsOf(parts.at(-1));
    const before = new Set(wordsOf(parts.slice(0, -1).join(' ')));
    if (last.length === 0 || last.every((w) => before.has(w))) parts.pop(); else break;
  }
  s = uncapitalise(parts.join(', '));
  return s.length > 120 ? `${s.slice(0, 117).replace(/\s+\S*$/, '')}…` : s;
}

/** True when two names have a word in common, so they can be about the same product. */
export function sharesWord(a, b) {
  const other = new Set(nameKey(b).split(' '));
  return nameKey(a).split(' ').some((w) => w.length > 2 && other.has(w));
}

export function cleanBrand(raw) {
  const first = plain(raw).split(/\s*[,;|]\s*/).find((b) => /[\p{L}\p{N}]/u.test(b));
  if (!first || /^(null|unknown|n\/?a|none|not a branded item|sans marque|no brand|undefined)$/i.test(first)) return null;
  const company = first.replace(/,?\s+(inc|llc|l\.l\.c|ltd|corp|corporation|co|company|incorporated)\.?$/i, '').trim();
  return uncapitalise(company || first).slice(0, 60);
}

/** "Starbucks, Caffe Latte, Tall" with brand Starbucks -> "Caffe Latte, Tall". */
export function withoutBrand(name, brand) {
  const low = (t) => t.toLowerCase().replace(/[’']/g, "'");
  if (!low(name).startsWith(low(brand))) return name;
  const rest = name.slice(brand.length).match(/^(?:'s)?\s*[,:-]\s*(.+)$/)?.[1];
  return rest && /\p{L}{3}/u.test(rest) ? rest.replace(/^\p{Ll}/u, (c) => c.toUpperCase()) : name;
}

const WEIGHT = /(\d+(?:[.,]\d+)?)\s*(grams?|grm|gr|g|millilit(?:er|re)s?|mlt|ml)\b\.?/gi;

/** Weight and unit written in a serving text: "2 cookies (30 g)" -> { size: 30, unit: 'g' }. */
export function servingWeight(text) {
  const hits = [...plain(text).matchAll(WEIGHT)];
  if (!hits.length) return null;
  const grams = hits.filter((h) => /^g/i.test(h[2]));
  const hit = (grams.length ? grams : hits).at(-1);
  const size = Number(hit[1].replace(',', '.'));
  return size > 0 ? { size, unit: /^g/i.test(hit[2]) ? 'g' : 'ml' } : null;
}

/** The household part of a serving text: "2 COOKIES (30 g)" -> "2 cookies". Null when only a weight is left. */
export function servingLabel(text) {
  let s = plain(text).replace(/\[[^\]]*\]?/g, ' ').replace(/quantity not specified|not specified|amount per serving|per serving|per container|as packaged|tamaño (de|por) raci[oó]n/gi, ' ')
    .replace(/\b(null|none|undefined|unknown|n\/a)\b/gi, ' ').replace(WEIGHT, ' ').replace(/\b\d+(?:[.,]\d+)?\s*(mg|kg)\b/gi, ' ');
  s = s.replace(/\bONZ\b/gi, 'oz').replace(/\bOZA\b/gi, 'fl oz').replace(/\(\s*[|/,=~≈-]*\s*\)/g, ' ').replace(/[|=~≈]+/g, ' ')
    .replace(/\b(about|approx\.?|approximately)\s*$/i, '').replace(/\s+/g, ' ').replace(/^[\s,/;:()-]+|[\s,/;:(-]+$/g, '').trim();
  if ((s.match(/\(/g) ?? []).length !== (s.match(/\)/g) ?? []).length) s = s.replace(/[()]/g, '').trim();
  s = s.replace(/^1\s+serving$/i, '').replace(/^(1\s+)?(serving|portion|per|serving size|unit|about|approx|package yields)$/i, '');
  s = s.replace(/\(\s*[/|,]\s*/g, '(').replace(/\s*\(\s*[\d.]+\s*oz\.?\s*\)/gi, '').replace(/^1 (?:portion|serving)\s*\(([^()]+)\)$/i, '$1');
  s = s.replace(/^(\d+)([a-z])/i, '$1 $2').replace(/\b(oz|tbsp|tsp|lb)\./gi, '$1').replace(/^1 (?=1 \p{L})/u, '').trim();
  if (!/\p{L}{2}/u.test(s) || s.length > 60 || /[{}<>*"\]�â€]|\bper\s*$|^\d+ about\b/.test(s)) return null;
  s = s.replace(/\p{Lu}{2,}/gu, (w) => w.toLowerCase()).replace(/\b(Tbsps?|Tsps?|Cups?|Pieces?|Slices?|Bars?|Cookies?)\b/g, (w) => w.toLowerCase());
  s = s.replace(/\b0\.25\b/, '1/4').replace(/\b0\.33\d*\b/, '1/3').replace(/\b0\.5\b/, '1/2').replace(/\b0\.6[67]\d*\b/, '2/3').replace(/\b0\.75\b/, '3/4').replace(/\b(\d+)\.0+\b/, '$1');
  return /^\d/.test(s) || /^(one|two|half|a|an)\b/i.test(s) ? s : /^\p{L}/u.test(s) ? `1 ${s}` : s;
}

const FILLER = new Set(['organic', 'pure', 'natural', 'premium', 'original', 'classic', 'the', 'a', 'and', 'of', 'with', 'all', '100', 'value', 'pack', 'size', 'family', 'fresh', 'quality', 'brand', 'usda', 'grade', 'certified', 'gourmet', 'real', 'new']);

/** Key for "the same food by name": words without sizes, filler and (optionally) the brand. */
export function nameKey(name, brand) {
  const s = plain(name).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/['’]/g, '').replace(/\b\d+([.,]\d+)?\s*(fl\.?\s*)?(oz|ounces?|g|kg|lbs?|ml|l|ct|count|pk|pack|gal|gallons?|liters?|litres?)\b/g, ' ');
  const drop = new Set(brand ? wordsOf(plain(brand).normalize('NFD').replace(/\p{M}/gu, '').replace(/['’]/g, '')) : []);
  const words = (s.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !FILLER.has(w) && !drop.has(w));
  return [...new Set(words.map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)))].sort().join(' ');
}

const NON_FOOD_CATEGORY = /non.?food|open.?beauty|open.?products|cosmetic|beauty|deodorant|soap|shampoo|shampoing|toothpaste|dentifrice|sunscreen|lotion|serum|dishwashing|detergent|cleaning|cleaner|tobacco|cigarette|pet.?food|dog.?food|cat.?food|hygiene|skin.?care|facial|razor|toilet|paper.?towel|diaper|makeup|mascara|lipstick|perfume|battery|candle(?!.*candy)|medicine|medication/i;
const NON_FOOD_NAME = /\b(shampoo|conditioner|deodorant|antiperspirant|toothpaste|mouthwash|oral rinse|body wash|hand soap|dish soap|bar soap|liquid soap|foaming soap|lotion|sunscreen|sun screen|detergent|dishwasher|bleach|disinfect\w*|wipes|toilet paper|paper towels?|kitchen (roll|tow\w*)|bath tissue|diapers?|tampons?|razors?|moisturi[sz]er|moisturi[sz]ing|cleanser|hair (spray|gel|mask|color)|nail polish|lip balm|chapstick|air freshener|trash bags?|batteries|cat litter|dog (food|treats?)|cat (food|treats?)|ibuprofen|acetaminophen|aspirin|bandages?|cigarettes?|vape|laundry|fabric softener|face (mask|cream|wash)|body (lotion|butter|spray|scrub)|healing (ointment|jelly)|petroleum jelly|dentifrice|dégraissant|savon|shampoing|gel douche)\b/i;

/** True for things nobody eats: a wrong scan, not a missing food. */
export function isNonFood(name, categories, brands = '') {
  if (categories && NON_FOOD_CATEGORY.test(categories)) return true;
  if (/\b(cerave|aquaphor|neutrogena|old spice|softsoap|l'oréal|loreal|garnier|colgate|crest|gillette|marlboro|maybelline|cetaphil|eucerin|tresemm[eé]|pantene|head & shoulders|therabreath|febreze|lysol|clorox|purina|pedigree)\b/i.test(brands)) return true;
  return NON_FOOD_NAME.test(name ?? '');
}
