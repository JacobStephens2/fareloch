import {
  hasAllMacros, roundFacts, scaleFacts, settlePer100, type NutritionFacts,
} from './nutrition.js';

type FoodMeasure = { label: string; gramWeight: number };

export interface ExternalFoodCandidate {
  name: string;
  brand: string | null;
  barcode: string | null;
  servingSize: number;
  servingUnit: string;
  // null: the source does not know this number.
  calories: number | null;
  carbsG: number | null;
  proteinG: number | null;
  fatG: number | null;
  fiberG: number | null;
  sugarG: number | null;
  source: 'openfoodfacts' | 'usda' | 'fatsecret';
  sourceId: string | null;
  measures?: FoodMeasure[];
}

export interface ExternalBarcodeCandidate {
  name: string;
  brand: string | null;
  barcode: string;
  serving_size: number;
  serving_unit: string;
  calories: number | null;
  carbs_g: number | null;
  protein_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  sugar_g: number | null;
  source: 'openfoodfacts' | 'fatsecret';
  source_id: string | null;
  measures?: FoodMeasure[];
}

const GRAMS_PER_OUNCE = 28.3495;
const KILOJOULES_PER_KCAL = 4.184;

// Providers send numbers as numbers or text, and leave out what they do not know.
function known(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function firstKnown(...values: (number | null)[]): number | null {
  return values.find(value => value !== null) ?? null;
}

// The serving in grams or millilitres. Without a usable one, a food is shown per 100 g.
function metricServing(size: unknown, unit: unknown): { size: number; unit: 'g' | 'ml'; stated: boolean } {
  const amount = known(size) ?? 0;
  const name = typeof unit === 'string' ? unit.trim().toLowerCase() : '';
  const liquid = ['ml', 'mlt', 'milliliter', 'millilitre'].includes(name);
  if (amount > 0) {
    if (liquid) return { size: amount, unit: 'ml', stated: true };
    if (['', 'g', 'gm', 'grm', 'gram', 'grams'].includes(name)) return { size: amount, unit: 'g', stated: true };
    if (['oz', 'onz'].includes(name)) return { size: Math.round(amount * GRAMS_PER_OUNCE * 10) / 10, unit: 'g', stated: true };
  }
  return { size: 100, unit: liquid ? 'ml' : 'g', stated: false };
}

function openFoodFactsServing(p: any) {
  const serving = metricServing(p.serving_quantity, p.serving_quantity_unit);
  const n = p.nutriments || {};
  // Everything is read per 100 g or ml. A per-serving number is only a second way to learn the same value.
  const per100 = (name: string) => {
    const perServing = serving.stated ? known(n[`${name}_serving`]) : null;
    return firstKnown(known(n[`${name}_100g`]), perServing === null ? null : perServing / serving.size * 100);
  };
  const kilojoules = firstKnown(per100('energy-kj'), per100('energy'));
  const facts = settlePer100({
    calories: firstKnown(per100('energy-kcal'), kilojoules === null ? null : kilojoules / KILOJOULES_PER_KCAL),
    carbsG: per100('carbohydrates'),
    proteinG: per100('proteins'),
    fatG: per100('fat'),
    fiberG: per100('fiber'),
    sugarG: per100('sugars'),
  }, {
    name: p.product_name || '',
    liquid: serving.unit === 'ml',
    alcoholG: (per100('alcohol') ?? 0) * 0.789, // Open Food Facts gives alcohol by volume.
    polyolsG: per100('polyols') ?? 0,
  });
  return { serving, facts: scaleFacts(facts, serving.size / 100) };
}

type UsdaNutrient = { nutrientName?: string; nutrientNumber?: string | number; unitName?: string; value?: unknown };

function usdaServing(f: any) {
  const serving = metricServing(f.servingSize, f.servingSizeUnit);
  const nutrients: UsdaNutrient[] = f.foodNutrients || [];
  const isKilojoules = (n: UsdaNutrient) => n.unitName?.toLowerCase() === 'kj' || String(n.nutrientNumber) === '268';
  const value = (matches: (n: UsdaNutrient) => boolean) => {
    const values = nutrients.filter(matches).map(n => known(n.value)).filter(amount => amount !== null);
    return values.find(amount => amount !== 0) ?? values[0] ?? null;
  };
  const named = (name: string) => value(n => n.nutrientName === name);
  const kilojoules = value(n => n.nutrientName === 'Energy' && isKilojoules(n));
  // Foundation foods often list only the Atwater energies, which are kcal too.
  const kcal = firstKnown(
    value(n => n.nutrientName === 'Energy' && !isKilojoules(n)),
    named('Energy (Atwater Specific Factors)'),
    named('Energy (Atwater General Factors)'),
  );
  // USDA search reports every data type, branded foods included, per 100 g or 100 ml.
  const facts = settlePer100({
    calories: firstKnown(kcal, kilojoules === null ? null : kilojoules / KILOJOULES_PER_KCAL),
    carbsG: named('Carbohydrate, by difference'),
    proteinG: named('Protein'),
    fatG: named('Total lipid (fat)'),
    fiberG: named('Fiber, total dietary'),
    sugarG: value(n => n.nutrientName === 'Sugars, total including NLEA' || n.nutrientName === 'Total Sugars'),
  }, {
    name: f.description || '',
    liquid: serving.unit === 'ml',
    alcoholG: named('Alcohol, ethyl') ?? 0,
    // USDA works out its own foods' energy with factors for each food. Only label data needs the test.
    checkEnergy: f.dataType === 'Branded',
  });
  return { serving, facts: scaleFacts(facts, serving.size / 100) };
}

function fatSecretServingFacts(serving: any): NutritionFacts {
  const facts: NutritionFacts = {
    calories: known(serving.calories), carbsG: known(serving.carbohydrate), proteinG: known(serving.protein),
    fatG: known(serving.fat), fiberG: known(serving.fiber), sugarG: known(serving.sugar),
  };
  const metric = metricServing(serving.metric_serving_amount, serving.metric_serving_unit);
  // Without a weight there is no per-100 figure to test, so only the missing energy is filled in.
  const factor = metric.stated ? 100 / metric.size : 0.01;
  // FatSecret lists no alcohol, so its energy cannot be tested against the macros.
  return scaleFacts(settlePer100(scaleFacts(facts, factor), { liquid: metric.unit === 'ml', checkEnergy: false }), 1 / factor);
}

function barcodeFacts(facts: NutritionFacts) {
  const { calories, carbsG, proteinG, fatG, fiberG, sugarG } = roundFacts(facts, 'stored');
  return { calories, carbs_g: carbsG, protein_g: proteinG, fat_g: fatG, fiber_g: fiberG, sugar_g: sugarG };
}

// Which barcode answer to trust: whole and not all zero, then a whole all-zero one, then known energy, then a bare name.
function barcodeAnswerRank(food: ExternalBarcodeCandidate): number {
  if (food.calories === null) return 0;
  if (!hasAllMacros({
    calories: food.calories, carbsG: food.carbs_g, proteinG: food.protein_g, fatG: food.fat_g, fiberG: null, sugarG: null,
  })) return 1;
  return food.calories || food.carbs_g || food.protein_g || food.fat_g ? 3 : 2;
}

// Construct once in production so search and barcode share the token lifetime.
export function createExternalFoodLookup(request: typeof fetch): {
  search(query: string): Promise<ExternalFoodCandidate[]>;
  barcode(code: string): Promise<ExternalBarcodeCandidate | null>;
} {
  // --- FatSecret OAuth 2.0 token cache ---
  let fatSecretToken: string | null = null;
  let fatSecretTokenExpiry = 0;

  async function getFatSecretToken(): Promise<string | null> {
    const clientId = process.env.FATSECRET_CLIENT_ID;
    const clientSecret = process.env.FATSECRET_CLIENT_SECRET;
    if (!clientId || !clientSecret) return null;

    // Reuse cached token if still valid (with 60s buffer)
    if (fatSecretToken && Date.now() < fatSecretTokenExpiry - 60_000) {
      return fatSecretToken;
    }

    const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const response = await request('https://oauth.fatsecret.com/connect/token', {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials&scope=premier barcode',
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      console.error('FatSecret token error:', response.status);
      return null;
    }

    const data = await response.json();
    fatSecretToken = data.access_token;
    fatSecretTokenExpiry = Date.now() + data.expires_in * 1000;
    return fatSecretToken;
  }

  // Score how closely a food name matches the search query (higher = better match)
  function relevanceScore(name: string, query: string): number {
    const n = (name || '').toLowerCase();
    const q = query.toLowerCase();
    if (n === q) return 100;                                    // exact match
    if (n.startsWith(q)) return 80;                             // name starts with query
    const words = n.split(/[\s,\-()]+/);
    if (words.some(w => w === q)) return 70;                    // a word matches exactly
    if (words.some(w => w.startsWith(q))) return 60;            // a word starts with query
    if (n.includes(q)) return 40;                               // query appears somewhere in name
    // Partial: count how many query words appear in the name
    const qWords = q.split(/\s+/);
    const matched = qWords.filter(qw => n.includes(qw)).length;
    if (matched === qWords.length) return 30;                   // all query words found
    return matched / qWords.length * 20;                        // fraction of query words found
  }

  async function search(query: string): Promise<ExternalFoodCandidate[]> {
    // Search external APIs
    const [offResults, usdaResults, fsResults] = await Promise.allSettled([
      searchOpenFoodFacts(query),
      searchUSDA(query),
      searchFatSecret(query),
    ]);

    const external: ExternalFoodCandidate[] = [];
    if (offResults.status === 'fulfilled') external.push(...offResults.value);
    if (usdaResults.status === 'fulfilled') external.push(...usdaResults.value);
    if (fsResults.status === 'fulfilled') external.push(...fsResults.value);

    // Sort by relevance + unit count bonus, then by source priority as tiebreaker
    const sourcePriority: Record<string, number> = { fatsecret: 0, usda: 1, openfoodfacts: 2 };
    const score = (item: ExternalFoodCandidate) => relevanceScore(item.name, query) + Math.min((item.measures?.length || 0) * 2, 10);
    external.sort((a, b) => {
      const rel = score(b) - score(a);
      if (rel !== 0) return rel;
      return (sourcePriority[a.source] ?? 9) - (sourcePriority[b.source] ?? 9);
    });
    return external;
  }

  async function barcode(code: string): Promise<ExternalBarcodeCandidate | null> {
    // Try Open Food Facts first
    let food: ExternalBarcodeCandidate | null = null;

    try {
      const response = await request(`https://world.openfoodfacts.org/api/v2/product/${code}.json`,
        { signal: AbortSignal.timeout(5000) });
      if (response.ok) {
        const data = await response.json();
        if (data.status === 1 && data.product) {
          const p = data.product;
          const { serving, facts } = openFoodFactsServing(p);
          food = {
            name: p.product_name || 'Unknown Product',
            brand: p.brands || null,
            barcode: code,
            serving_size: serving.size,
            serving_unit: serving.unit,
            ...barcodeFacts(facts),
            source: 'openfoodfacts',
            source_id: code,
          };
        }
      }
    } catch {
      // Open Food Facts failed, will try FatSecret
    }

    // An answer with gaps, or with nothing but zeros, is only used when FatSecret has no better one.
    // With no numbers anywhere, the product is still returned so its name can be offered.
    if (!food || barcodeAnswerRank(food) < 3) {
      const fallback = await barcodeFatSecret(code);
      if (fallback && (!food || barcodeAnswerRank(fallback) > barcodeAnswerRank(food))) food = fallback;
    }
    return food;
  }

  // Helper: search Open Food Facts
  async function searchOpenFoodFacts(query: string): Promise<ExternalFoodCandidate[]> {
    try {
      const url = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(query)}&search_simple=1&action=process&json=1&page_size=10&fields=product_name,brands,code,nutriments,serving_quantity,serving_quantity_unit`;
      const response = await request(url, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) return [];
      const data = await response.json();
      return (data.products || [])
        .filter((p: any) => p.product_name)
        .map((p: any) => {
          const { serving, facts } = openFoodFactsServing(p);
          return {
            name: p.product_name,
            brand: p.brands || null,
            barcode: p.code || null,
            servingSize: serving.size,
            servingUnit: serving.unit,
            ...roundFacts(facts, 'display'),
            source: 'openfoodfacts',
            sourceId: p.code || null,
          };
        });
    } catch {
      return [];
    }
  }

  // Helper: search USDA FoodData Central
  async function searchUSDA(query: string): Promise<ExternalFoodCandidate[]> {
    try {
      const apiKey = process.env.USDA_API_KEY || 'DEMO_KEY';
      const url = `https://api.nal.usda.gov/fdc/v1/foods/search?query=${encodeURIComponent(query)}&pageSize=10&api_key=${apiKey}`;
      const response = await request(url, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) return [];
      const data = await response.json();
      return (data.foods || []).map((f: any) => {
        const isBranded = f.dataType === 'Branded';
        const { serving, facts } = usdaServing(f);

        // Build measures array from foodMeasures and householdServingFullText
        const measures: { label: string; gramWeight: number }[] = [];

        // Default serving
        if (isBranded && f.householdServingFullText && serving.stated) {
          measures.push({ label: f.householdServingFullText, gramWeight: serving.size });
        }

        // FNDDS / SR Legacy measures
        if (f.foodMeasures && Array.isArray(f.foodMeasures)) {
          for (const m of f.foodMeasures) {
            if (m.disseminationText && m.gramWeight && m.disseminationText !== 'Quantity not specified') {
              measures.push({ label: m.disseminationText, gramWeight: m.gramWeight });
            }
          }
        }

        return {
          name: f.description || 'Unknown',
          brand: f.brandName || f.brandOwner || null,
          barcode: f.gtinUpc || null,
          servingSize: serving.size,
          servingUnit: serving.unit,
          ...roundFacts(facts, 'display'),
          source: 'usda',
          sourceId: String(f.fdcId),
          measures: measures.length > 0 ? measures : undefined,
        };
      });
    } catch {
      return [];
    }
  }

  // Helper: get structured food details from FatSecret (premier food.get.v4)
  async function getFatSecretFood(token: string, foodId: string): Promise<ExternalFoodCandidate | null> {
    try {
      const url = `https://platform.fatsecret.com/rest/server.api?method=food.get.v4&food_id=${foodId}&format=json`;
      const response = await request(url, {
        headers: { 'Authorization': `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;

      const data = await response.json();
      const food = data.food;
      if (!food) return null;

      const servings = Array.isArray(food.servings?.serving)
        ? food.servings.serving
        : food.servings?.serving ? [food.servings.serving] : [];

      // Use first serving as default
      const defaultServing = servings[0];
      if (!defaultServing) return null;

      const servingSize = parseFloat(defaultServing.metric_serving_amount) || 100;
      const servingUnit = defaultServing.metric_serving_unit || 'g';

      // Build measures array from all servings
      const measures: { label: string; gramWeight: number }[] = [];
      for (const s of servings) {
        const label = s.serving_description;
        const grams = s.metric_serving_unit === 'g'
          ? parseFloat(s.metric_serving_amount)
          : s.metric_serving_unit === 'oz'
            ? parseFloat(s.metric_serving_amount) * 28.3495
            : parseFloat(s.metric_serving_amount);
        if (label && grams) {
          measures.push({ label, gramWeight: Math.round(grams * 10) / 10 });
        }
      }

      return {
        name: food.food_name || 'Unknown',
        brand: food.brand_name || null,
        barcode: null,
        servingSize,
        servingUnit,
        ...roundFacts(fatSecretServingFacts(defaultServing), 'display'),
        source: 'fatsecret',
        sourceId: String(food.food_id),
        measures: measures.length > 0 ? measures : undefined,
      };
    } catch {
      return null;
    }
  }

  // Helper: search FatSecret (premier scope — structured nutrition via food.get.v4)
  async function searchFatSecret(query: string): Promise<ExternalFoodCandidate[]> {
    try {
      const token = await getFatSecretToken();
      if (!token) return [];

      // Step 1: search for food IDs
      const url = `https://platform.fatsecret.com/rest/server.api?method=foods.search&search_expression=${encodeURIComponent(query)}&max_results=10&format=json`;
      const response = await request(url, {
        headers: { 'Authorization': `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return [];

      const data = await response.json();
      const foods = data.foods?.food;
      if (!foods || !Array.isArray(foods)) return [];

      // Step 2: fetch structured details for each food in parallel
      const details = await Promise.allSettled(
        foods.map((f: any) => getFatSecretFood(token, f.food_id))
      );

      return details
        .filter((r): r is PromiseFulfilledResult<ExternalFoodCandidate> => r.status === 'fulfilled' && r.value != null)
        .map(r => r.value);
    } catch {
      return [];
    }
  }

  // Helper: barcode lookup via FatSecret (premier barcode scope)
  async function barcodeFatSecret(code: string): Promise<ExternalBarcodeCandidate | null> {
    try {
      const token = await getFatSecretToken();
      if (!token) return null;

      // Step 1: find food_id for barcode
      const findUrl = `https://platform.fatsecret.com/rest/server.api?method=food.find_id_for_barcode&barcode=${encodeURIComponent(code)}&format=json`;
      const findResponse = await request(findUrl, {
        headers: { 'Authorization': `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!findResponse.ok) return null;

      const findData = await findResponse.json();
      const foodId = findData.food_id?.value;
      if (!foodId) return null;

      // Step 2: get structured nutrition details
      const f = await getFatSecretFood(token, foodId);
      if (!f) return null;

      // Return snake_case fields to match barcode route's DB insert
      return {
        name: f.name,
        brand: f.brand,
        barcode: code,
        serving_size: f.servingSize,
        serving_unit: f.servingUnit,
        calories: f.calories,
        carbs_g: f.carbsG,
        protein_g: f.proteinG,
        fat_g: f.fatG,
        fiber_g: f.fiberG,
        sugar_g: f.sugarG,
        source: 'fatsecret',
        source_id: f.sourceId,
        measures: f.measures,
      };
    } catch {
      return null;
    }
  }

  return { search, barcode };
}
