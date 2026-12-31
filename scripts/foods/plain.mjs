// Plain water, salt, single spices, black coffee and unsweetened tea without numbers: what they
// hold is known without a label. Water and salt are 0; the others take the values of a USDA
// ordinary-food record, whose id is kept. Anything flavoured, sweetened or mixed is left alone.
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

const DRINKS = [
  { need: /\b(black|unsweetened)\b/, noun: /\bcoffee\b|\bcold brew\b/, id: 171890 },
  { need: /\bunsweetened\b/, noun: /\bgreen tea\b/, id: 171911 },
  { need: /\bunsweetened\b/, noun: /\btea\b/, id: 173227 },
];
const DRINK_WORD = set('black unsweetened coffee cold brew brewed iced ice tea green real fresh freshly ready to drink house blend dark medium roast plain');

const only = (list, ...allowed) => list.every((w) => FILLER.has(w) || allowed.some((s) => s.has(w)));

/** food: { name, brand, cats, cat, quantity }. Returns { kind, record } (a USDA food id) or null. */
export function plainFood({ name, brand, cats, cat, quantity }) {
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
  const spoken = fold(name);
  const drink = DRINKS.find((d) => d.noun.test(spoken) && d.need.test(spoken));
  // Beans, leaves and instant powder are bought dry; only what is sold ready to drink is known.
  if (drink && only(rest, DRINK_WORD) && /\d\s*(ml|cl|l|fl\.?\s*oz)\b/i.test(quantity ?? '') && !/bean|ground|bag|pod|capsule|instant|loose/i.test(text)) return { kind: 'coffee or tea', record: drink.id };
  return null;
}
