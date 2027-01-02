// Plain water, salt, single spices and a few foods with one ingredient, without numbers: what they hold is known
// without a label. Water and salt are 0; the others take the values of a USDA ordinary-food record, whose id is kept.
// Anything flavoured, sweetened or mixed is left alone.
const fold = (s) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’]/g, ' ');
const words = (s) => fold(s).match(/\p{L}+/gu) ?? [];
const set = (s) => new Set(s.split(/\s+/).filter(Boolean));

const FILLER = set(`the a of de d du des la le les el and with y et with from in pack packs bottle bottles bottled case ct count oz fl ml l cl liter liters
  litre litres gallon gal can cans x value size mini large small product n no new 100 pure natural naturally naturelle naturel natural naturale naturell
  organic premium quality great all jug family`);

const WATER_NOUN = set('water waters agua eau eaux wasser mineralwasser acqua aqua apa vann vatten vand woda voda vesi su viz water mineraalwater quellwasser tafelwasser sodavand вода 水 ماء مياه nuoc');
const WATER_WORD = set(`spring mineral minerals drinking purified distilled still sparkling carbonated artesian alkaline seltzer soda club ionized
  enhanced glacier mountain volcanic deionized filtered steam reverse osmosis fluoride infant nursery baby non uncarbonated low sodium source sourced
  minerale minerales gazeuse plate gazeifiee source mineralizada natural sin gas con purificada manantial destilada potable potabila plata carbogazoasa
  frizzante effervescente naturale leggermente stilles medium classic spritzig sprudel mit ohne kohlensaure natuurlijk bruisend licht mineralna gazowana niegazowana
  питьевая минеральная природная негазированная газированная ph taste for crisp refreshing`);
const WATER_CATEGORY = /^(\w\w:)?(waters?|(natural |table |spring |mineral |drinking |distilled |purified |bottled |mountain |sparkling |artesian |carbonated |non-carbonated |mildly |low |premium[- ]bottle[- ]?|natural-spring-|baby-|deionized )+(mineral |bottled |spring |natural )*waters?|eaux?[- ]minerales?|eaux?[- ]de[- ]source|bottled-water)$/i;
// Whatever hints at anything but plain water.
const NOT_WATER = new RegExp(`flavo|aromati|sweeten|sugar|sucre|juice|jus|zumo|vitamin|protein|collagen|coconut|coco\\b|tonic|birch|maple|aloe|cactus|barley|rose|orange blossom|enhancer|infus|essence|
  lemon|lime|limon|citron|zitron|orange|berry|berries|cherry|peach|mango|apple|pomme|apfel|grape|pamplemousse|melon|pineapple|guava|passion|fruit|kiwi|pear\\b|plum|apricot|cranberr|pomegranate|yuzu|hibiscus|cucumber|mint|menthe|ginger|
  elderflower|vanilla|cola|coffee|cafe|tea\\b|the\\b.*glace|energy|sport|caffein|probiotic|kombucha|beer|vodka|hard |alcohol|spiked|wine|whisk|rum\\b|liqueur|syrup|sirop|milk|soup|tuna|chicken|sardine|fish|ham\\b|beans|canned|lentil|
  hydration|drops|powder|tablet|supplement|magnesium|enhance.* flavor|relax|calm|hemp|cbd|hydrogen|variety|medley|sparkling ice|clearly canadian|unicorn|mayhem|leche|turkey|roast|spf|spindrift|la ?croix|waterloo|bubly|hint\\b|\\bbai\\b|propel|vitaminwater|liquid death|gatorade|smoothie|soda\\b(?!.*club)`.replace(/\s*\n\s*/g, ''), 'i');

const WATER_BRAND = /\b(aquafina|dasani|evian|fiji|perrier|volvic|vittel|cristaline|poland spring|deer park|ozarka|zephyrhills|arrowhead|ice mountain|smartwater|pure life|acqua panna|san pellegrino|gerolsteiner|topo chico|sidi ali|salvetat|badoit|vichy)\b/;

const SALT_NOUN = set('salt salts sal sel salz meersalz sale zout zeezout sol');
const SALT_WORD = set(`sea table kosher himalayan himalaya himalaia pink iodized iodised iodine rock coarse fine finely ground grain grains grinder grinders crystals crystal flakes flake
  mediterranean atlantic pacific celtic mineral cooking pickling canning rosa marina gruesa fina yodada fleur fiore rose gris grey gray black white fin gros marin mer meer
  shaker refill extra ancient unrefined primordial plain real mill feines grob salina fint free flowing`);
const SALT_CATEGORY = /^(\w\w:)?((table|sea|iodi[sz]ed|himalaya|himalayan|pink|kosher|rock|coarse|fine) )*salts?$|^fleurs de sel$|^\w\w:sels? roses?$/i;

// name words -> USDA record (SR Legacy, "Spices, ...")
const SPICES = [
  ['cinnamon canela cannelle zimt', 171320], ['turmeric curcuma', 172231], ['paprika pimenton', 171329], ['cumin comino', 170923], ['oregano', 171328],
  ['ginger', 170926, 'ground powder'], ['nutmeg muscade', 171326], ['clove cloves', 171321], ['allspice', 171315], ['cardamom', 170919], ['coriander', 170922, 'seed seeds ground powder'],
  ['thyme tomillo', 170938, 'dried ground leaves leaf'], ['rosemary', 171333, 'dried ground leaves leaf'], ['basil', 171317, 'dried ground leaves leaf'], ['parsley', 170930, 'dried flakes'], ['sage', 170935, 'ground dried rubbed'],
  ['marjoram', 170928], ['tarragon', 170937, 'dried'], ['bay laurel', 170917, 'leaves leaf'], ['cayenne', 170932], ['saffron', 170934], ['fennel', 171323, 'seed seeds'], ['caraway', 170918], ['anise', 171316, 'seed seeds'],
  ['fenugreek', 171324, 'seed seeds ground powder'], ['garlic ajo', 171325, 'powder powdered granulated'], ['onion cebolla', 171327, 'powder powdered granulated'], ['pepper peppercorn peppercorns pimienta', 170931, 'black peppercorn peppercorns negra'],
  ['curry', 170924, 'powder'], ['chili chile', 171319, 'powder'],
].map(([names, id, needs]) => ({ names: set(names), id, needs: needs ? set(needs) : null }));
const SPICE_WORD = set(`ground powder powdered dried whole stick sticks leaves leaf seed seeds spice spices ceylon saigon vietnamese fine coarse grinder adjustable mill smoked sweet dulce hungarian spanish
  black cracked granulated flakes rubbed mexican molida molido en polvo pepper red organic malabar tellicherry medium grind pure entera entero root`);
const SPICE_CATEGORY = /spice|herbs|condiment|seasoning|cinnamon|powder|pepper|paprika|turmeric|oregano|cumin|nutmeg|groceries/i;

// Other foods with one ingredient, or nothing added that counts: [kind, USDA record, names of it, other words allowed, rule].
// Kept only where products of the same kind with a label reading agree with the USDA record within label rounding
// (5 or 10 kcal, 1 g) at least 9 times in 10, over 20 products or more; the counts stand beside each.
// Measured and left out: almonds 117 of 134, maple syrup 197 of 225, walnuts 155 of 175, rolled oats 262 of 310,
// milk 766 of 991, pecans 80 of 113, rice 439 of 672, chia 131 of 191, lentils 12 of 65, honey, fresh fruit and
// vegetables (packs differ, or too few to tell), ground and instant coffee (1 of 8), beer, wine and spirits (0 of 10).
// `size` is the range a serving may have; outside it, `serving` or the USDA record's own is used.
// Tea takes the values of the cup, not of the leaves, which keep their calories: a 2 g bag and a cup both come out near nothing.
const TEA = `bag bags teabag teabags loose leaf leaves black green white oolong herbal decaf decaffeinated caffeine sencha assam ceylon darjeeling english irish breakfast orange pekoe cut single
  rooibos chamomile camomile peppermint spearmint hibiscus nettle string tagless round individually wrapped yellow label`;
const EGGS = `large extra jumbo medium brown white grade a aa b cage free range pasture pastured raised farm fresh chicken hen hens vegetarian fed dozen shell omega enriched certified humane`;
const FOODS = [
  ['tea', 173227, 'tea teas', TEA, { // 36 of 37
    without: /\b(iced|ice|instant|powder|matcha|chai|sweet|latte|milk|kombucha|concentrate|slim|detox|sleep)\b/, filed: /\bteas?\b/, dry: true, sizes: [[1, 5], [150, 500]], serving: { sv: 237, su: 'ml', sl: '1 cup brewed' } }],
  ['eggs', 171287, 'egg eggs', EGGS, { without: /whites|yolk|liquid|boiled|chocolate|creme|mini|egg.?land/, sizes: [[30, 75]] }], // 519 of 550; Egg-Land's are leaner
  ['white or cane sugar', 169655, 'sugar sugars', 'cane granulated white raw pure fine extra turbinado demerara unbleached evaporated packets cubes fair trade unrefined', { // 60 of 61
    needs: 'cane granulated white raw turbinado demerara', without: /free|less|zero|lower|powdered|brown|snap|cookie/, sizes: [[2, 15]] }],
  ['brown sugar', 168833, 'sugar', 'brown light dark golden cane pure granulated', { needs: 'brown', without: /free|less|zero|lower|cinnamon|bourbon/, sizes: [[2, 15]] }], // 30 of 31
  ['olive oil', 171413, 'oil', 'olive extra virgin pure light tasting cold pressed first press italian spanish greek mediterranean unfiltered robust smooth refined', { // 1016 of 1033
    needs: 'olive', without: /spray|infused|garlic|lemon|chili|truffle|balsamic|blend/, sizes: [[10, 16]], perMl: 0.92, serving: { sv: 14, su: 'g', sl: '1 tbsp' } }],
  ['cider vinegar', 173469, 'vinegar', 'apple cider raw unfiltered mother filtered', { needs: 'cider', without: /gumm|capsule|drink|tonic|honey/, sizes: [[10, 35]] }], // 84 of 89
  ['distilled vinegar', 172237, 'vinegar', 'distilled white', { needs: 'distilled white', without: /wine|balsamic|cleaning/, sizes: [[10, 35]] }], // 41 of 41
  ['corn starch', 169698, 'starch cornstarch', 'corn pure', { needs: 'corn cornstarch', sizes: [[5, 20]], serving: { sv: 8, su: 'g', sl: '1 tbsp' } }], // 53 of 53
  ['all-purpose flour', 168894, 'flour', 'all purpose enriched bleached unbleached wheat white', { needs: 'purpose', without: /gluten/, sizes: [[25, 40]], serving: { sv: 30, su: 'g', sl: '1/4 cup' } }], // 90 of 97
  ['butter', 173410, 'butter', 'salted unsalted sweet cream sticks grade aa a', { needs: 'salted unsalted cream', without: /peanut|almond|cookie|spread|whipped|cocoa|body|shea|apple|light/, sizes: [[10, 16]] }], // 228 of 232
].map(([kind, record, names, others, rule]) => ({ kind, record, names: set(names), others: set(others), ...rule, needs: rule.needs ? set(rule.needs) : null }));
// Categories under which the same words mean something else.
const ELSEWHERE = /juice|drink|soda|snack|dried|dehydrat|canned|jams?\b|spread|sauce|puree|dessert|candy|candies|confection|chocolate|chip|crisp|yogurt|supplement|season|soup|salad|meal|dish|pickle|flavou?red|gum|baby|cosmetic|biscuit|cookie|cake|bar\b|bars\b|pastr|bread|cream|cheese|cocktail|sandwich|milk substitute|iced|sweetened/i;

/** One of the foods above, by name, brand and categories. */
function singleFood(name, brand, rest, groups, quantity, sv) {
  const spoken = fold(`${name ?? ''} ${brand ?? ''}`);
  const filed = fold(groups.join(' | ')).replace(/plant-based (foods and )?beverages|foods and beverages|hot beverages|unsweetened|beverages? preparations?|non-?sweetened/g, ' ');
  return FOODS.find((f) => {
    if (!rest.some((w) => f.names.has(w)) || (f.needs && !rest.some((w) => f.needs.has(w))) || !only(rest, f.names, f.others)) return false;
    if (f.without?.test(spoken) || (f.filed && !f.filed.test(filed)) || ELSEWHERE.test(f.kind === 'butter' ? filed.replace(/spreads?|cream/g, '') : filed)) return false;
    if (!f.dry) return true;
    // "Green tea" in a bottle is often sweetened: there must be a sign of bags or leaves, and none of a drink.
    if (/\d\s*(ml|cl|l|fl\.?\s*oz)\b/i.test(quantity ?? '')) return false;
    return /\b(tea ?bags?|loose|leaf|herbal|tagless)\b|tea-?bags|teas in|tea leaves/.test(`${spoken} | ${filed}`) || /\d\s*(g|oz|ct|count|bags?)\b/i.test(quantity ?? '') || (sv > 0 && sv <= 5);
  }) ?? null;
}

/**
 * The serving and the numbers for a food filled from a USDA record: the product's own serving when it is a likely one,
 * otherwise the usual one ("551 ml" of blueberries was the pack). plain: from plainFood; own and usual: { sv, su, sl }.
 */
export function plainServing(plain, own, usual) {
  const likely = own.sv > 0 && (!plain.sizes || plain.sizes.some(([lo, hi]) => own.sv >= lo && own.sv <= hi));
  const s = likely ? own : plain.serving ?? usual;
  return { sv: s.sv, su: s.su, sl: s.sl, factor: s.su === 'ml' ? plain.perMl ?? 1 : 1 };
}

const only = (list, ...allowed) => list.every((w) => FILLER.has(w) || allowed.some((s) => s.has(w)));

/** food: { name, brand, cats, cat, quantity, sv }. Returns { kind, record (a USDA food id), and for some sizes, serving, perMl } or null. */
export function plainFood({ name, brand, cats, cat, quantity, sv }) {
  const own = new Set(words(brand));
  const all = words(name);
  const rest = all.filter((w) => !own.has(w));
  const groups = [...new Set([...(cats ?? '').split(','), cat ?? ''].map((c) => c.trim()).filter(Boolean))];
  const text = fold(`${name ?? ''} | ${brand ?? ''} | ${groups.join(' | ')}`).replace(/\b(unsweetened|unflavou?red|non-alcoholic)\b/g, ' ');

  if (!NOT_WATER.test(text)) {
    const named = (all.some((w) => WATER_NOUN.has(w)) || /\bclub soda\b|\bseltzer\b/.test(fold(name))) && only(rest, WATER_NOUN, WATER_WORD);
    // "Waters" and "Carbonated waters" also hold flavoured drinks: there the name must speak of water too.
    const spoken = all.some((w) => WATER_NOUN.has(w)) || WATER_BRAND.test(fold(name));
    const main = (cat ?? groups[0] ?? '').trim();
    const filed = WATER_CATEGORY.test(main) || (/unsweetened beverages/i.test(main) && groups.some((g) => WATER_CATEGORY.test(g)));
    const exact = groups.some((g) => WATER_CATEGORY.test(g) && !/^(\w\w:)?(carbonated |sparkling )?waters?$/i.test(g));
    if (named || (filed && (exact || spoken))) return { kind: 'water', record: 174158 };
  }
  // Chips and chocolate are called "Sea salt" too, so the category must say salt, or the name more than that.
  const salty = groups.some((g) => SALT_CATEGORY.test(g));
  const foreign = groups.some((g) => !SALT_CATEGORY.test(g) && !/condiment|groceries|seasoning|undefined|spice|salt/i.test(g));
  if (all.some((w) => SALT_NOUN.has(w)) && only(rest, SALT_NOUN, SALT_WORD) && !foreign) {
    const special = rest.filter((w) => !SALT_NOUN.has(w) && w !== 'sea' && !FILLER.has(w)).length > 0;
    if (salty || special) return { kind: 'salt', record: 173468 };
  }
  const spice = SPICES.find((s) => rest.some((w) => s.names.has(w)) && (!s.needs || rest.some((w) => s.needs.has(w))) && only(rest, s.names, SPICE_WORD));
  if (spice && groups.some((g) => SPICE_CATEGORY.test(g)) && !groups.some((g) => /snack|chip|crisp|cereal|candy|gum|tea|supplement|fresh|vegetable|sauce|bread|cook|cake/i.test(g))
    && !(rest.includes('red') && spice.id === 170931) && !(rest.includes('white') && spice.id === 170931)) return { kind: 'spice', record: spice.id };
  return singleFood(name, brand, rest, groups, quantity, sv);
}
