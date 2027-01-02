// The agent contract deliberately excludes owner-only authentication and token management.
type Schema = Record<string, unknown>;
const text = { type: 'string' };
const number = { type: 'number' };
const boolean = { type: 'boolean' };
const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const date = { ...text, format: 'date' };
const positive = { ...number, exclusiveMinimum: 0 };
const nullable = (schema: Schema) => ({ anyOf: [schema, { type: 'null' }] });
const list = (items: Schema) => ({ type: 'array', items });
const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });
const object = (properties: Record<string, Schema>, required?: string[]) => ({
  type: 'object', properties, ...(required?.length && { required }),
});
const choice = (...values: string[]) => ({ ...text, enum: values });
const mealType = choice('breakfast', 'lunch', 'dinner', 'snack');
const phase = choice('lean-gain', 'maintenance', 'mini-cut');
const check = choice('creatine', 'carotenoids');
const macros = { calories: number, carbsG: number, proteinG: number, fatG: number };
const stored = { calories: number, carbs_g: number, protein_g: number, fat_g: number };
const profile = {
  firstName: text, heightInches: number, currentWeightLbs: number, targetWaistInches: nullable(number),
  targetCalories: number, targetCarbsG: number, targetProteinG: number, targetFatG: number,
  workoutTargetCalories: number, workoutTargetCarbsG: number, workoutTargetProteinG: number, workoutTargetFatG: number,
};
const food = {
  name: { ...text, minLength: 1 }, brand: nullable(text), barcode: nullable(text), servingSize: positive,
  servingUnit: text, ...macros, fiberG: number, sugarG: number,
};
const measures = list(object({ label: text, gramWeight: positive }, ['label', 'gramWeight']));
const notKnown = nullable({ ...text, description: 'Comma-separated nutrition fields whose 0 means the number is not known.' });
const externalNumbers = Object.fromEntries([...Object.keys(macros), 'fiberG', 'sugarG'].map(key =>
  [key, nullable({ ...number, description: 'Null when the source does not know it.' })]));
const savedFood = {
  name: text, brand: nullable(text), barcode: nullable(text), serving_size: number,
  serving_unit: text, ...stored, fiber_g: number, sugar_g: number, source: text, source_id: nullable(text),
  not_known: notKnown,
};
const recipe = {
  name: { ...text, minLength: 1 }, totalServings: positive, servingUnit: text, manualCalories: nullable(number),
  manualCarbsG: nullable(number), manualProteinG: nullable(number), manualFatG: nullable(number),
  ingredients: list(ref('IngredientInput')),
};
const savedRecipe = {
  id, name: text, total_servings: number, serving_unit: text, manual_calories: nullable(number),
  manual_carbs_g: nullable(number), manual_protein_g: nullable(number), manual_fat_g: nullable(number),
};
const meal = { date, mealType, ...macros };
const weight = {
  date, time: { ...text, pattern: '^$|^([01][0-9]|2[0-3]):[0-5][0-9]$', description: 'Local clock time, HH:mm. Omit for an untimed reading.' },
  weightLbs: nullable({ ...number, minimum: 50, maximum: 500 }),
  waistInches: nullable({ ...number, minimum: 20, maximum: 60 }), notes: nullable(text),
};
const schemas = {
  Macros: object(macros, Object.keys(macros)),
  Profile: object({ id, email: text, emailVerified: boolean, ...profile }),
  Food: object({ id, ...savedFood, measures: nullable({ ...text, description: 'JSON-encoded array of label and gramWeight pairs.' }) }),
  ExternalFood: { ...object({ ...food, ...externalNumbers, source: text, sourceId: nullable(text), measures }, ['name', 'source']), additionalProperties: false },
  BarcodeFood: object({ id, ...savedFood, measures: { anyOf: [measures, text, { type: 'null' }] } }),
  IngredientInput: object({ foodId: id, servings: positive, qty: positive, unitLabel: text }, ['foodId']),
  Ingredient: object({
    id, food_id: id, servings: number, qty: nullable(number), unit_label: nullable(text),
    name: text, brand: nullable(text), serving_size: number, serving_unit: text, ...stored, measures: nullable(text),
    not_known: notKnown,
  }),
  Recipe: object(savedRecipe),
  RecipeSummary: object({ ...savedRecipe, ingredientCount: number, perServing: ref('Macros'),
    ingredientsNotKnown: { ...boolean, description: 'True when an ingredient has a macro nobody knows, so perServing is too low.' } }),
  Meal: object({
    id, date, meal_type: mealType, servings: number, food_id: nullable(id), recipe_id: nullable(id),
    food_name: nullable(text), food_brand: nullable(text), recipe_name: nullable(text), ...stored,
    serving_size: nullable(number), serving_unit: nullable(text), note: nullable(text),
    unit_scale: nullable(number), unit_label: nullable(text), created_at: text,
  }),
  Day: object({
    date, isWorkoutDay: boolean, checks: list(check), targets: ref('Macros'), totals: ref('Macros'),
    remaining: ref('Macros'), perMeal: ref('Macros'),
    groups: list(object({
      mealType, entries: list(ref('Meal')), totals: ref('Macros'),
      status: choice('', 'low', 'partial', 'on-track'), proteinHit: boolean,
    })),
  }),
  Reading: object({
    id, date, time: text, weight_lbs: nullable(number), waist_inches: nullable(number), notes: nullable(text),
  }),
  History: object({
    logs: list(ref('Reading')), entries: list(ref('Reading')), latestWaist: nullable(ref('Reading')),
    targetWaistInches: nullable(number), aboveCeiling: nullable(boolean),
    trend: object({
      points: list(object({ date, weightLbs: number })), currentMeanLbs: nullable(number),
      previousMeanLbs: nullable(number), weeklyChangeLbs: nullable(number),
    }),
  }),
  Error: object({ error: text }, ['error']),
};

export const requestSchemas = new Map<string, Schema>();
export { schemas };

const paths: Record<string, Record<string, unknown>> = {};
const pathParams: Record<string, Schema> = { id, code: text, date, startDate: date, endDate: date, phase };
const json = (schema: Schema) => ({ 'application/json': { schema } });
const success = object({ success: boolean });
const includeSummary = { includeSummary: boolean };
const csv = 'text/csv';

function operation(method: 'get' | 'put' | 'post' | 'delete', path: string, operationId: string,
  summary: string, output: Schema | typeof csv, body?: Schema, query: Record<string, Schema> = {}) {
  if (body) {
    if (body.type === 'object') body = { ...body, additionalProperties: false, minProperties: 1 };
    requestSchemas.set(operationId, body);
  }
  const write = method !== 'get' && path !== '/nutrition/preview';
  const parameters = [
    ...Array.from(path.matchAll(/{(\w+)}/g), ([, name]) =>
      ({ name, in: 'path', required: true, schema: pathParams[name] })),
    ...Object.entries(query).map(([name, schema]) => ({ name, in: 'query', required: name === 'q', schema })),
    ...(write ? [{ name: 'Idempotency-Key', in: 'header', required: false,
      description: 'One unique key per intended write. Reuse with identical method, URL and JSON on retry for 24 hours.',
      schema: { ...text, pattern: '^[!-~]{1,128}$' } }] : []),
  ];
  const content = output === csv ? { [csv]: { schema: text } } : json(output);
  paths[path] ??= {};
  paths[path][method] = {
    operationId, summary, parameters, 'x-fareloch-access': write ? 'write' : 'read',
    ...(body && { requestBody: { required: true, content: json(body) } }),
    responses: {
      '200': { description: 'Success', content },
      default: { description: '400 invalid request, 401 invalid token, 403 insufficient access, 404 missing record, 409 conflict, 429 rate limit or 500 server error',
        content: json(ref('Error')) },
    },
  };
}

const userResult = object({ user: ref('Profile') });
const mealResult = object({ meal: ref('Meal') });
const foodResult = object({ food: ref('Food') });
const foodList = object({ foods: list(ref('Food')) });
const measurement = object({ log: ref('Reading') });
const workout = object({ isWorkoutDay: boolean }, ['isWorkoutDay']);
const checks = object({ checks: list(check) });

operation('get', '/auth/me', 'getProfile', 'Read profile, measurements and targets', userResult);
operation('put', '/auth/me', 'updateProfile', 'Update supplied fields. Set targetWaistInches to null to clear it.',
  userResult, object(profile));
operation('get', '/dashboard/{date}', 'getDashboard', 'Read a day with targets, signed remaining amounts and per-meal status', ref('Day'));
operation('get', '/phase-presets', 'listPresets', 'Preview targets for the current profile weight',
  object({ presets: list(object({ phase, rest: ref('Macros'), workout: ref('Macros') })) }));
operation('put', '/phase-presets/{phase}', 'applyPreset', 'Replace both target groups using the current weight', userResult);
operation('get', '/workout-days/{date}', 'getWorkoutDay', 'Read workout status', workout);
operation('put', '/workout-days/{date}', 'setWorkoutDay', 'Set workout status', workout, workout);
operation('get', '/daily-checks/{date}', 'getChecks', 'List completed daily checks', checks);
operation('put', '/daily-checks/{date}', 'setCheck', 'Set one daily check', checks, object({ key: check, checked: boolean }, ['key', 'checked']));
operation('post', '/nutrition/preview', 'previewNutrition', 'Preview a food, recipe, draft ingredients or manual macros without saving',
  object({ servings: number, unitScale: number, unitLabel: nullable(text), perServing: ref('Macros'), display: ref('Macros'), totals: ref('Macros'),
    notKnown: { ...list(choice(...Object.keys(macros))), description: 'Macros shown too low because a number is not known. Ask the account owner before logging.' } }),
  object({ foodId: id, recipeId: id, quantity: positive, measure: text, totalServings: positive, ingredients: recipe.ingredients, ...macros }));

operation('get', '/foods/search', 'searchFoods', 'Search saved and external foods. includeLogFood adds entered foods and recipes.',
  object({ foods: list(ref('Food')), external: list(ref('ExternalFood')), recipes: list(ref('RecipeSummary')), entered: list(ref('Food')) }),
  undefined, { q: text, savedOnly: boolean, includeLogFood: boolean });
operation('get', '/foods/barcode/{code}', 'getBarcode', 'Look up a barcode. Write access automatically saves new results.',
  object({ food: ref('BarcodeFood') }));
operation('get', '/foods/recent', 'recentFoods', 'List up to 20 recently logged foods', foodList);
operation('get', '/foods/entered', 'enteredFoods', 'List distinct foods used in meals', foodList);
operation('get', '/foods/custom', 'customFoods', 'List manual foods', foodList);
operation('post', '/foods', 'createFood', 'Create a custom food, calculating omitted calories from grams', foodResult, object(food, ['name']));
operation('put', '/foods/{id}', 'editFood', 'Update fields of a saved food', foodResult, object(food));
operation('delete', '/foods/{id}', 'deleteFood', 'Remove an unused food', success);
operation('post', '/foods/save-external', 'saveExternalFood', 'Save a candidate from search and get its local food ID', foodResult, ref('ExternalFood'));

operation('get', '/meals/{date}', 'listMeals', 'Read all entries for one day', object({ meals: list(ref('Meal')) }));
operation('get', '/meals/totals/{startDate}/{endDate}', 'getTotals', 'List daily totals in an inclusive range',
  object({ totals: list(object({ date, total_calories: number, total_carbs: number, total_protein: number, total_fat: number })) }));
operation('post', '/meals', 'logMeal', 'Log a food ID, recipe ID or explicit calories',
  mealResult, object({ ...meal, foodId: id, recipeId: id, servings: positive, note: text, unitLabel: nullable(text), unitScale: positive }, ['date', 'mealType']));
operation('post', '/meals/quick', 'quickAdd', 'Log manual nutrition. Omit calories to calculate from grams.',
  mealResult, object({ ...meal, name: text }, ['date', 'mealType']));
operation('put', '/meals/{id}', 'editMeal', 'Edit an entry. Changing servings alone rescales linked nutrition.',
  mealResult, object({ servings: positive, mealType, note: text, ...macros }));
operation('delete', '/meals/{id}', 'deleteMeal', 'Delete a single entry', success);
operation('post', '/meals/copy', 'copyDay', 'Append all source entries to the destination day',
  object({ copied: number }), object({ fromDate: date, toDate: date }, ['fromDate', 'toDate']));
operation('get', '/meals/export/csv', 'exportMeals', 'Download full meal history', csv);

operation('get', '/recipes', 'listRecipes', 'List recipes with per-serving nutrition', object({ recipes: list(ref('RecipeSummary')) }));
operation('get', '/recipes/{id}', 'getRecipe', 'Read recipe and ingredient occurrences', object({ recipe: ref('Recipe'), ingredients: list(ref('Ingredient')) }));
operation('post', '/recipes', 'createRecipe', 'Create a recipe from ingredients or manual whole-recipe nutrition',
  object({ recipe: object({ id, name: text, totalServings: number }), summary: ref('RecipeSummary') }), object(recipe, ['name']), includeSummary);
operation('put', '/recipes/{id}', 'editRecipe', 'An ingredient list replaces all ingredients. Omitted manual macros are cleared.',
  object({ success: boolean, summary: ref('RecipeSummary') }), object(recipe), includeSummary);
operation('post', '/recipes/{id}/copy', 'duplicateRecipe', 'Duplicate the saved recipe',
  object({ recipe: object({ id }), summary: ref('RecipeSummary') }), undefined, includeSummary);
operation('delete', '/recipes/{id}', 'deleteRecipe', 'Remove an unused recipe', success);

operation('get', '/weight', 'getMeasurements', 'Read weight and waist history. includeSummary adds trend and waist comparison.',
  ref('History'), undefined, { limit: { ...id, default: 90, maximum: 365 }, includeSummary: boolean });
operation('post', '/weight', 'logMeasurement', 'Log weight or waist or both. Replaces a matching date and time.',
  measurement, object(weight, ['date']));
operation('put', '/weight/{id}', 'editMeasurement', 'Correct one reading, preserving omitted fields', measurement, object(weight));
operation('delete', '/weight/{id}', 'deleteMeasurement', 'Delete a measurement', success);
operation('get', '/weight/export/csv', 'exportMeasurements', 'Download full measurement history', csv);

export const openApi = {
  openapi: '3.1.0',
  info: { title: 'Fareloch tracking API', version: '1.0.0',
    description: 'Use a personal API token from Settings. All dates are local calendar dates. See /agents.md for workflows.' },
  servers: [{ url: '/api' }],
  security: [{ apiToken: [] }],
  components: { securitySchemes: { apiToken: { type: 'http', scheme: 'bearer', bearerFormat: 'Fareloch API token' } }, schemas },
  paths,
};
