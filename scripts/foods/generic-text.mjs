// Turns USDA's catalogue wording into everyday names: "Cheese, cheddar" -> "Cheddar cheese".
import { plain, uncapitalise } from './text.mjs';

const HEADS = new Set(['cheese', 'bread', 'cookies', 'crackers', 'oil', 'soup', 'milk', 'rice', 'muffins', 'pie', 'cake', 'sausage', 'salad dressing', 'sauce', 'yogurt', 'noodles', 'syrup', 'syrups', 'vinegar', 'flour', 'squash', 'peppers', 'lettuce', 'pickles', 'juice', 'candies', 'ice creams', 'rolls']);
const DROP_HEADS = new Set(['fish', 'crustaceans', 'mollusks', 'nuts', 'seeds', 'beverages', 'cereals', 'snacks', 'candies', 'fast foods', 'fast food', 'spices', 'alcoholic beverage', 'cereals ready-to-eat', 'restaurant', 'game meat', 'sweeteners', 'leavening agents', 'desserts', 'toppings', 'frozen novelties', 'formulated bar']);
const SKIP = /^(infant formula|babyfood|baby food|baby toddler|industrial oil|usda commodity|gerber|zwieback|child formula|human milk|milk, human|formulated|pawpaw|school lunch|puddings.*dry mix)|alaska native|navajo|northern plains|southwest\b.*indian|shoshone|apache|hopi|new zealand|0% moisture|commodity/i;

/** Null when the entry is not worth offering in a food diary. */
export function everydayName(raw) {
  let s = plain(raw);
  if (SKIP.test(s)) return null;
  s = s.replace(/\s*\((includes foods for|formerly|includes usda)[^)]*\)/gi, '').replace(/,?\s*\b(NFS|NS as to [^,]*|not further specified)\b/g, '')
    .replace(/,\s*(all commercial varieties|year round average|mature seeds|broilers? or fryers?|commercially prepared|all varieties|all areas|unspecified|domestic)\b/gi, '')
    .replace(/separable lean and fat/gi, 'lean and fat').replace(/separable lean only/gi, 'lean only').replace(/,\s*trimmed to [\d/]+"\s*fat/gi, '')
    .replace(/,\s*without (added )?salt\b/gi, '').replace(/,\s*(choice|select|all grades)(?=,|$)/gi, '')
    .replace(/\bready-to-eat\b/gi, 'ready to eat').replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/,\s*$/, '');
  let parts = s.split(/,\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1 && DROP_HEADS.has(parts[0].toLowerCase())) parts = parts.slice(1);
  if (parts.length > 1 && HEADS.has(parts[0].toLowerCase()) && parts[1].split(' ').length <= 3 && !/\d|^(raw|dry|cooked|canned|plain|with|without|low|reduced|fat|whole)\b/i.test(parts[1])) {
    parts = [`${parts[1]} ${parts[0].toLowerCase().replace(/^syrups$/, 'syrup').replace(/^ice creams$/, 'ice cream')}`, ...parts.slice(2)];
  }
  s = uncapitalise(parts.join(', ')).replace(/\b\p{Lu}{4,}(['’]\p{Lu})?\b/gu, (w) => w[0] + w.slice(1).toLowerCase());
  s = s.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  return s.length > 110 ? null : s;
}

const FRACTIONS = [[/^0?\.25\b/, '1/4'], [/^0?\.33\d*\b/, '1/3'], [/^0?\.5\b/, '1/2'], [/^0?\.6[67]\d*\b/, '2/3'], [/^0?\.75\b/, '3/4'], [/^(\d+)\.0+\b/, '$1']];

/** "1 medium (7\" to 7-7/8\" long)" -> "1 medium". Null for amounts that are no help. */
export function measureLabel(raw, keepAll = false) {
  let s = plain(raw).replace(/\btablespoons?\b/gi, 'tbsp').replace(/\bteaspoons?\b/gi, 'tsp').replace(/\bundetermined\b/gi, '').replace(/\s+/g, ' ').trim();
  if (!keepAll && /quantity not specified|guideline amount|RACC|NLEA|cubic inch|yield from|\blb\b.*(as purchased|with refuse)|serving size not/i.test(s)) return null;
  for (const [from, to] of FRACTIONS) s = s.replace(from, to);
  s = s.replace(/\s*\([^)]*("|\bdia\b|\blong\b|approx)[^)]*\)/g, '').replace(/,?\s*\bNFS\b/g, '').replace(/^1 1 /, '1 ').trim();
  return s.length > 48 ? null : s || null;
}
