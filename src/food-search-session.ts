import type { ExternalFood, Food, Recipe, UnknownProduct } from './types';
import type { FoodPack } from './food-pack';
import type { foods as foodOperations } from './api';
import { textSpan } from './views/food-search-text';
import { createMountedLifetime } from './mounted-lifetime';
import { appendQuickLogButton } from './views/quick-log-button';
import { renderRecipeRow } from './views/recipe-list-session';
import { packAttribution } from './views/food-sources';
import { hasKnownCalories, isKnown, notKnownText, type MacroField } from './known-nutrition';
import { hasGoodMatch, packFoodToExternal, sameBarcode, sameProduct } from './pack-foods';

export interface FoodSearchResult {
  foods: Food[];
  external: ExternalFood[];
}

type Source = 'search' | 'default' | null;
type FoodSearchSnapshot = { query: string; source: Source } & (
  | { status: 'ready' | 'partial'; result: FoodSearchResult }
  // 'offered': the Food pack had a good match, so the online services wait to be asked.
  | { status: 'inactive' | 'idle' | 'local' | 'debouncing' | 'loading' | 'offered' | 'error'; result: null }
);

const TYPING_PAUSE = 400;
// How much longer the online services wait for a Food pack that is there but slow, as over a poor signal.
const SLOW_PACK_PAUSE = 1100;

function createFoodSearchSession({ search, searchPack, isPackPresent, onPackFoods, loadDefault, showLocalResults, onChange }: {
  search: (query: string, onSaved: (foods: Food[]) => void) => Promise<FoodSearchResult>;
  // Resolves to null when there is no Food pack to ask.
  searchPack: (query: string) => Promise<ExternalFood[] | null>;
  isPackPresent: () => boolean;
  onPackFoods: (foods: ExternalFood[]) => void;
  loadDefault?: () => Promise<FoodSearchResult>;
  showLocalResults: boolean;
  onChange: (snapshot: FoodSearchSnapshot) => void;
}) {
  let query = '';
  let active = false;
  let disposed = false;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let packWait: 'waiting' | 'overdue' | 'done' = 'done';
  let onlineAsked = false;

  function invalidate() {
    clearTimeout(timer);
    timer = undefined;
    revision++;
  }

  function publish(status: Exclude<FoodSearchSnapshot['status'], 'ready' | 'partial'>, source: Source) {
    onChange({ query, status, source, result: null });
  }

  async function load(source: 'search' | 'default', current: number) {
    publish('loading', source);
    try {
      const result = await (source === 'search' ? search(query, foods => {
        if (current === revision && active && !disposed) {
          onChange({ query, status: 'partial', source, result: { foods, external: [] } });
        }
      }) : loadDefault!());
      if (current === revision && active && !disposed) {
        onChange({ query, status: 'ready', source, result });
      }
    } catch {
      if (current === revision && active && !disposed) publish('error', source);
    }
  }

  // The pack answers while the user types. It decides whether the online services are asked at all.
  async function consultPack(current: number) {
    const found = await searchPack(query).catch(() => null);
    if (current !== revision || !active || disposed) return;
    const overdue = packWait === 'overdue';
    packWait = 'done';
    if (found) onPackFoods(found);
    if (onlineAsked) return;
    if (found && hasGoodMatch(query, found)) {
      clearTimeout(timer);
      publish('offered', 'search');
    } else if (overdue) searchOnline(current);
  }

  function searchOnline(current: number) {
    clearTimeout(timer);
    onlineAsked = true;
    void load('search', current);
  }

  function resume() {
    if (!active) {
      publish('inactive', null);
    } else if (query.length >= 2) {
      const current = revision;
      publish('debouncing', 'search');
      onlineAsked = false;
      packWait = 'waiting';
      timer = setTimeout(() => {
        if (packWait === 'done' || !isPackPresent()) return searchOnline(current);
        packWait = 'overdue';
        timer = setTimeout(() => searchOnline(current), SLOW_PACK_PAUSE);
      }, TYPING_PAUSE);
      void consultPack(current);
    } else if (query && showLocalResults) {
      publish('local', 'search');
    } else if (loadDefault) {
      void load('default', revision);
    } else {
      publish('idle', null);
    }
  }

  return {
    setQuery(rawQuery: string) {
      if (disposed) return;
      invalidate();
      query = rawQuery.trim();
      resume();
    },
    searchOnline() {
      if (!disposed && active && query.length >= 2 && !onlineAsked) searchOnline(revision);
    },
    setActive(next: boolean) {
      if (disposed || active === next) return;
      invalidate();
      active = next;
      resume();
    },
    dispose() {
      if (disposed) return;
      invalidate();
      disposed = true;
    },
  };
}

type Presentation = 'meal' | 'ingredient';

interface LocalSearchResults {
  snapshot: FoodSearchSnapshot;
  entered: HTMLDivElement;
  recipes: HTMLDivElement;
  online: HTMLDivElement;
  enteredIds: Set<number>;
  hasRecipeMatches: boolean;
  pack?: PackResults;
}

// Present only while there is a Food pack. Saved Foods this device knows of then show at once too.
interface PackResults {
  savedHost: HTMLDivElement;
  host: HTMLDivElement;
  saved: Food[];
  foods: ExternalFood[];
  answered: boolean;
}

interface ResultChoice {
  row: HTMLElement;
  select: () => void;
}

interface ResultSetRender {
  target: HTMLElement;
  choices: ResultChoice[];
}

// Query revisions own reads, result sets own choices, and accepted saves belong to this mount.
export function mountFoodSearch(root: HTMLElement, { kind, foods, pack, findEnteredFoods, findSavedFoods, savedRecipes, onSelect, onUnknownNutrition, onQueryInput, isParentLive = () => true }: {
  kind: Presentation;
  foods: Pick<typeof foodOperations, 'search' | 'recent' | 'saveExternal'>;
  pack?: Pick<FoodPack, 'status' | 'search'>;
  findEnteredFoods?: (query: string) => Food[];
  // Saved Foods kept on this device, asked for only beside a Food pack.
  findSavedFoods?: (query: string) => Food[];
  savedRecipes?: { find: (query: string) => Recipe[]; onSelect: (recipe: Recipe) => void };
  onSelect: (food: Food) => void;
  // Without this, a found food is saved even if nobody knows its calories.
  onUnknownNutrition?: (product: UnknownProduct) => void;
  onQueryInput?: () => void;
  isParentLive?: () => boolean;
}) {
  const input = root.querySelector<HTMLInputElement>(kind === 'meal' ? '#food-search' : '#ing-search')!;
  const host = root.querySelector<HTMLElement>(kind === 'meal' ? '#tab-content' : '#ing-results')!;
  const resultSets = new Map<HTMLElement, () => void>();
  let localSearch: LocalSearchResults | undefined;
  let lastSnapshot: FoodSearchSnapshot = { query: '', status: 'inactive', source: null, result: null };
  let packPresent = false;
  const packStatus = pack
    ? pack.status().then(status => { packPresent ||= status.state !== 'absent'; }, () => {})
    : undefined;

  async function searchPack(text: string): Promise<ExternalFood[] | null> {
    if (!pack) return null;
    const found = await pack.search(text);
    if (found.length) packPresent = true;
    else await packStatus;
    return packPresent ? found.map(packFoodToExternal) : null;
  }

  function retireResultSets() {
    for (const retire of resultSets.values()) retire();
    resultSets.clear();
  }

  function retireResultSet(target: HTMLElement) {
    resultSets.get(target)?.();
    resultSets.delete(target);
  }

  function replaceResultSet(target: HTMLElement, render: (set: ResultSetRender) => void) {
    retireResultSet(target);
    target.replaceChildren();
    const choices: ResultChoice[] = [];
    render({ target, choices });
    if (!choices.length) return;

    const lifetime = createMountedLifetime(target, { ownedNodes: choices.map(choice => choice.row) });
    resultSets.set(target, lifetime.dispose);
    for (const { row, select } of choices) {
      row.addEventListener('click', () => {
        if (isLive() && lifetime.isLive()) select();
      }, { signal: lifetime.signal });
    }
  }

  function appendRows(items: (Food | ExternalFood)[], { target, choices }: ResultSetRender) {
    const list = kind === 'meal' ? document.createElement('div') : target;
    if (kind === 'meal') list.className = 'food-list';
    for (const food of items) {
      const row = resultRow(food, kind, true);
      choices.push({
        row,
        select: () => {
          if ('serving_size' in food) onSelect(food);
          else void selectExternal(food);
        },
      });
      list.append(row);
    }
    if (kind === 'meal') target.append(list);
  }

  async function selectExternal(external: ExternalFood) {
    if (external.calories === null && onUnknownNutrition) {
      onUnknownNutrition(external);
      return;
    }
    try {
      const { food } = await foods.saveExternal(external);
      if (isLive()) onSelect(food);
    } catch {
      if (isLive()) alert(navigator.onLine ? 'Failed to save food' : 'You need a signal to add this food to your account.');
    }
  }

  function renderResults(set: ResultSetRender, result: FoodSearchResult, enteredIds?: Set<number>, hasLocalMatches = false) {
    const { target } = set;
    const { foods } = result;
    const shown = localSearch?.pack?.foods ?? [];
    const external = shown.length ? result.external.filter(food => !shown.some(other => sameProduct(food, other))) : result.external;
    const saved = enteredIds?.size ? foods.filter(food => !enteredIds.has(food.id)) : foods;
    const headed = kind === 'meal' || packPresent;
    if (headed && saved.length) target.append(textHeading('Saved Foods'));
    if (saved.length) appendRows(saved, set);
    if (headed && external.length) target.append(textHeading('External Results'));
    if (external.length) appendRows(external, set);
    if (kind === 'meal' && external.some(food => food.source === 'fatsecret')) {
      const attribution = document.createElement('div');
      attribution.className = 'api-attribution';
      attribution.innerHTML = '<a href="https://platform.fatsecret.com" target="_blank" rel="noopener">Powered by FatSecret Platform API</a>';
      target.append(attribution);
    }
    if (!hasLocalMatches && !saved.length && !external.length) {
      target.innerHTML = kind === 'meal'
        ? '<p class="text-muted">No results found</p>'
        : '<p class="text-muted" style="padding:8px">No results</p>';
    }
  }

  function renderStatus(section: HTMLElement, snapshot: FoodSearchSnapshot, enteredIds?: Set<number>, hasLocalMatches = false) {
    replaceResultSet(section, set => {
      const { target } = set;
      if (snapshot.status === 'ready' || snapshot.status === 'partial') {
        if (snapshot.source === 'default') {
          if (snapshot.result.foods.length) {
            target.append(textHeading('Recent'));
            appendRows(snapshot.result.foods, set);
          } else target.innerHTML = '<p class="text-muted">Type to search for foods</p>';
        } else {
          renderResults(set, snapshot.result, enteredIds, hasLocalMatches);
          if (snapshot.status === 'partial') target.insertAdjacentHTML('beforeend', '<p class="text-muted">Searching external foods...</p>');
        }
      } else if (snapshot.status === 'error') {
        target.innerHTML = snapshot.source === 'default'
          ? '<p class="text-muted">Type to search for foods</p>'
          : kind === 'meal' ? '<p class="form-error">Search failed</p>' : '<p class="form-error" style="padding:8px">Search failed</p>';
      } else if (snapshot.status === 'offered') {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-outline btn-block search-online';
        button.textContent = 'Search online';
        target.append(button);
        set.choices.push({ row: button, select: query.searchOnline });
      } else if ((kind === 'meal' || packPresent) && (snapshot.status === 'loading' || snapshot.status === 'debouncing')) {
        target.innerHTML = `<div class="loading-spinner">${snapshot.source === 'search' ? 'Searching...' : 'Loading...'}</div>`;
      } else if (snapshot.status === 'local' && !hasLocalMatches) {
        target.innerHTML = '<p class="text-muted">Type at least two characters to search online</p>';
      }
    });
  }

  function renderEntered(results: LocalSearchResults) {
    const entered = findEnteredFoods?.(results.snapshot.query) ?? [];
    results.enteredIds = new Set(entered.map(food => food.id));
    replaceResultSet(results.entered, set => {
      if (!entered.length) return;
      set.target.append(textHeading('Entered Foods'));
      appendRows(entered, set);
    });
  }

  function renderRecipes(results: LocalSearchResults) {
    if (!savedRecipes) return;
    const recipes = savedRecipes.find(results.snapshot.query);
    results.hasRecipeMatches = recipes.length > 0;
    replaceResultSet(results.recipes, ({ target, choices }) => {
      if (!recipes.length) return;
      const list = document.createElement('div');
      list.className = 'food-list';
      for (const recipe of recipes) {
        const row = document.createElement('button');
        row.type = 'button';
        row.setAttribute('aria-label', recipe.name);
        renderRecipeRow(row, recipe);
        choices.push({ row, select: () => savedRecipes.onSelect(recipe) });
        list.append(row);
      }
      target.append(textHeading('Recipes'), list);
    });
  }

  // The caller's own Foods come first, so the pack leaves out what they already have with its numbers.
  function renderPackFoods(found: ExternalFood[]) {
    if (!isLive()) return;
    // The first answer can be how this mount learns that there is a pack. Rows already found online stay put.
    if (!localSearch && !host.querySelector('.food-item')) buildSections(lastSnapshot);
    const results = localSearch;
    if (!results || results.online.parentNode !== host) return;
    const shown = results.pack ?? addPackSections(results);
    if (shown.host.parentNode !== host) return;
    const { snapshot } = results;
    const savedOnline = snapshot.result?.foods ?? [];
    const mine = [...(findEnteredFoods?.(snapshot.query) ?? []), ...shown.saved, ...savedOnline].filter(hasKnownCalories);
    const online = snapshot.result?.external ?? [];
    shown.answered = true;
    shown.foods = found.filter(food =>
      !mine.some(saved => sameBarcode(saved.barcode, food.barcode) || (saved.source === food.source && saved.source_id === food.sourceId)) &&
      !online.some(other => sameProduct(food, other)));
    if (shown.foods.length) {
      // Rows found online are already under the finger, so a slow pack goes below them.
      if (results.online.querySelector('.food-item')) {
        host.append(shown.host);
        if (snapshot.status === 'partial') {
          // The rest of the online answer goes below the pack in turn.
          results.online.querySelector(':scope > p')?.remove();
          shown.saved = [...shown.saved, ...savedOnline];
          results.online = document.createElement('div');
          host.append(results.online);
          renderOnline(results);
        }
      }
      replaceResultSet(shown.host, set => {
        set.target.append(textHeading('Fareloch Foods'));
        appendRows(shown.foods, set);
        const attribution = document.createElement('div');
        attribution.className = 'api-attribution';
        attribution.innerHTML = packAttribution(new Set(shown.foods.map(food => food.source)));
        set.target.append(attribution);
      });
    }
    if (snapshot.status === 'debouncing') {
      input.classList.add('searching');
      renderOnline(results);
    }
    showIngredientResults(results);
  }

  function renderSaved(results: LocalSearchResults) {
    const shown = results.pack;
    if (!shown) return;
    shown.saved = (findSavedFoods?.(results.snapshot.query) ?? []).filter(food => !results.enteredIds.has(food.id)).slice(0, 20);
    replaceResultSet(shown.savedHost, set => {
      if (!shown.saved.length) return;
      set.target.append(textHeading('Saved Foods'));
      appendRows(shown.saved, set);
    });
  }

  function showIngredientResults({ entered, recipes, online, pack: shown }: LocalSearchResults) {
    if (kind !== 'ingredient') return;
    host.classList.toggle('hidden', ![entered, recipes, online, shown?.savedHost, shown?.host].some(section => section?.childElementCount));
  }

  function renderOnline(results: LocalSearchResults) {
    if (results.online.parentNode !== host) {
      retireResultSet(results.online);
      results.online = document.createElement('div');
      host.append(results.online);
    }
    const enteredIds = results.entered.parentNode === host ? results.enteredIds : undefined;
    const hasRecipes = results.recipes.parentNode === host && results.hasRecipeMatches;
    const { pack: shown, snapshot } = results;
    // The pack answers in a few milliseconds, so no spinner flashes up while it does.
    if (shown && !shown.answered && snapshot.status === 'debouncing') {
      replaceResultSet(results.online, () => {});
      return;
    }
    const listedIds = shown ? new Set([...(enteredIds ?? []), ...shown.saved.map(food => food.id)]) : enteredIds;
    renderStatus(results.online, snapshot, listedIds,
      Boolean(listedIds?.size) || hasRecipes || Boolean(shown?.foods.length));
  }

  function hasSearchSection({ entered, recipes, online }: LocalSearchResults) {
    return entered.parentNode === host || recipes.parentNode === host || online.parentNode === host;
  }

  // The local rows stay attached as the online request publishes its progress and results.
  function buildSections(snapshot: FoodSearchSnapshot): LocalSearchResults {
    retireResultSets();
    const entered = document.createElement('div');
    const recipes = document.createElement('div');
    const online = document.createElement('div');
    const results: LocalSearchResults = { snapshot, entered, recipes, online, enteredIds: new Set(), hasRecipeMatches: false };
    localSearch = results;
    host.replaceChildren(entered, recipes, online);
    renderEntered(results);
    renderRecipes(results);
    if (packPresent) addPackSections(results);
    return results;
  }

  function addPackSections(results: LocalSearchResults): PackResults {
    const added: PackResults = {
      savedHost: document.createElement('div'), host: document.createElement('div'), saved: [], foods: [], answered: false,
    };
    results.pack = added;
    results.online.before(added.savedHost, added.host);
    // Saved Foods found online are on screen already. More of them above would push those rows down.
    if (!results.online.querySelector('.food-item')) renderSaved(results);
    return added;
  }

  function render(snapshot: FoodSearchSnapshot) {
    if (!isLive()) return;
    lastSnapshot = snapshot;
    input.classList.toggle('searching', (snapshot.status === 'debouncing' && !packPresent) || snapshot.status === 'partial' ||
      (snapshot.status === 'loading' && snapshot.source === 'search'));
    if (snapshot.source === 'search' && (findEnteredFoods || savedRecipes || packPresent)) {
      let results = localSearch;
      if (!results || !hasSearchSection(results) || snapshot.status === 'debouncing' || snapshot.status === 'local') {
        results = buildSections(snapshot);
      }
      results.snapshot = snapshot;
      renderOnline(results);
      showIngredientResults(results);
      return;
    }
    localSearch = undefined;
    // The parent owns the shared meal tab host while search is inactive.
    if (kind === 'meal' && snapshot.status === 'inactive') return;
    if (kind === 'ingredient') {
      host.classList.toggle('hidden', snapshot.status !== 'ready' && snapshot.status !== 'partial' && snapshot.status !== 'error');
    }
    renderStatus(host, snapshot);
  }

  const query = createFoodSearchSession({
    search: (text, onSaved) => foods.search(text, onSaved),
    searchPack,
    isPackPresent: () => packPresent,
    onPackFoods: renderPackFoods,
    loadDefault: kind === 'meal' ? async () => ({ foods: (await foods.recent()).foods, external: [] }) : undefined,
    showLocalResults: !!findEnteredFoods,
    onChange: render,
  });
  const { isLive: isMounted, signal, dispose } = createMountedLifetime(root, {
    cleanup: () => {
      retireResultSets();
      query.dispose();
    },
  });
  // A parent's fixed controls can depart while this child's own root stays connected.
  const isLive = () => isMounted() && isParentLive();

  // New rows above pack rows would push those out from under the finger. They appear with the next query.
  const holdsRowsStill = () => Boolean(localSearch?.pack?.foods.length && localSearch.pack.host.parentNode === host);

  const controls = {
    setQuery(raw: string) {
      if (!isLive()) return;
      retireResultSets();
      input.value = raw;
      query.setQuery(raw);
    },
    setActive(next: boolean) {
      if (!isLive()) return;
      if (!next) retireResultSets();
      query.setActive(next);
    },
    refreshEnteredFoods() {
      if (!isLive() || localSearch?.entered.parentNode !== host || holdsRowsStill()) return;
      renderEntered(localSearch);
      renderSaved(localSearch);
      renderOnline(localSearch);
    },
    refreshRecipes() {
      if (!isLive() || localSearch?.recipes.parentNode !== host || holdsRowsStill()) return;
      renderRecipes(localSearch);
      renderOnline(localSearch);
    },
    dispose,
  };
  input.addEventListener('input', () => {
    if (!isLive()) return;
    controls.setQuery(input.value);
    onQueryInput?.();
  }, { signal });
  return controls;
}

// Each connected, exclusively owned explicit-tab host gets one read and lifetime.
export function mountSavedFoodList(host: HTMLElement, options: {
  read: () => Promise<{ foods: Food[] }>;
  onSelect: (food: Food) => void;
  onQuickLog?: (food: Food) => Promise<void>;
  // Which foods one tap may log. Without this, those with known calories.
  canQuickLog?: (food: Food) => boolean;
  isParentLive?: () => boolean;
} & ({ kind: 'recent' } | { kind: 'custom'; onCreate: () => void })): () => void {
  const { isLive: isMounted, signal, dispose } = createMountedLifetime(host);
  const isLive = () => isMounted() && (options.isParentLive?.() ?? true);

  async function load() {
    if (!isLive()) return;
    host.innerHTML = '<div class="loading-spinner">Loading...</div>';
    try {
      const { foods } = await options.read();
      if (!isLive()) return;
      host.replaceChildren();
      if (options.kind === 'custom') {
        const create = document.createElement('button');
        create.id = 'create-food-btn';
        create.className = 'btn btn-outline btn-block';
        create.style.marginBottom = '12px';
        create.textContent = '+ Create Custom Food';
        create.addEventListener('click', () => {
          if (isLive() && host.contains(create)) options.onCreate();
        }, { signal });
        host.append(create);
      }
      if (!foods.length) {
        const empty = document.createElement('p');
        empty.className = 'text-muted';
        empty.textContent = options.kind === 'recent' ? 'No recent foods' : 'No custom foods yet';
        host.append(empty);
        return;
      }
      const list = document.createElement('div');
      list.className = 'food-list';
      for (const food of foods) {
        const { onQuickLog, canQuickLog = hasKnownCalories } = options;
        const quick = onQuickLog && canQuickLog(food) ? onQuickLog : undefined;
        const row = resultRow(food, 'meal', false, Boolean(quick));
        const isCurrent = () => isLive() && host.contains(row);
        row.addEventListener('click', () => {
          if (isCurrent()) options.onSelect(food);
        }, { signal });
        if (quick) appendQuickLogButton(row, food.name, () => quick(food), isCurrent, signal);
        list.append(row);
      }
      host.append(list);
    } catch {
      if (!isLive()) return;
      host.innerHTML = options.kind === 'recent'
        ? '<p class="form-error">Failed to load recent foods</p>'
        : '<p class="form-error">Failed to load foods</p>';
    }
  }

  void load();
  return dispose;
}

function textHeading(text: string) {
  const heading = document.createElement('h4');
  heading.className = 'section-label';
  heading.textContent = text;
  return heading;
}

// One tap logs a row with a quick-log button, so that row also says what its missing numbers count as.
function resultRow(food: Food | ExternalFood, kind: Presentation, showSource: boolean, quickLogs = false) {
  const known = (field: Parameters<typeof isKnown>[1], value: number) => ('id' in food && !isKnown(food, field) ? null : value);
  const detail = 'serving_size' in food ? {
    serving: `${food.serving_size}${food.serving_unit}${savedMeasureSuffix(food.measures)}`,
    calories: known('calories', food.calories), carbs: known('carbs_g', food.carbs_g),
    protein: known('protein_g', food.protein_g), fat: known('fat_g', food.fat_g),
  } : {
    serving: `${food.servingSize}${food.servingUnit}${measureCountSuffix(food.measures?.length ?? 0)}`,
    calories: food.calories, carbs: food.carbsG, protein: food.proteinG, fat: food.fatG,
  };
  const missing: MacroField[] = [
    ...(detail.calories === null ? ['calories' as const] : []), ...(detail.carbs === null ? ['carbs_g' as const] : []),
    ...(detail.protein === null ? ['protein_g' as const] : []), ...(detail.fat === null ? ['fat_g' as const] : []),
  ];
  const unknown = notKnownText(missing, quickLogs);
  const item = document.createElement('div');
  item.className = kind === 'meal' ? 'food-item' : 'food-item food-item-sm';
  const info = document.createElement('div');
  info.className = 'food-item-info';
  const serving = textSpan('food-serving', showSource ? `${detail.serving} · ` : detail.serving);
  if (showSource) serving.append(sourceLabel(food.source));
  if (kind === 'ingredient' && detail.calories !== null) serving.append(document.createTextNode(` · ${Math.round(detail.calories)} kcal`));
  info.append(
    textSpan('food-item-name', kind === 'ingredient' && food.brand ? `${food.name} (${food.brand})` : food.name),
    ...(kind === 'meal' && food.brand ? [textSpan('food-brand', food.brand)] : []),
    serving,
    ...(unknown ? [textSpan('food-serving food-not-known', unknown)] : []),
    ...('checked' in food && food.checked === 'label' ? [textSpan('food-checked', 'Checked against the label')] : []),
  );
  item.append(info, macroChips(detail, kind === 'meal'));
  return item;
}

type RowNumbers = { calories: number | null; carbs: number | null; protein: number | null; fat: number | null };

function measureCountSuffix(count: number): string {
  return count ? ` · ${count + 1} units` : '';
}

function savedMeasureSuffix(measures: string | null): string {
  try {
    const parsed = measures ? JSON.parse(measures) : [];
    return parsed.length ? measureCountSuffix(parsed.length) : '';
  } catch {
    return '';
  }
}

const SOURCE_LABELS: Record<string, string> = {
  fatsecret: 'FatSecret',
  usda: 'USDA',
  openfoodfacts: 'OFF',
};

function sourceLabel(source: string): HTMLSpanElement {
  const label = document.createElement('span');
  label.className = 'food-source';
  const text = Object.prototype.hasOwnProperty.call(SOURCE_LABELS, source) ? SOURCE_LABELS[source] : undefined;
  if (text) label.classList.add(`source-${source}`);
  label.textContent = text ?? source;
  return label;
}

function macroChips(macros: RowNumbers, showCalories: boolean): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'food-item-macros';
  if (showCalories && macros.calories !== null) row.append(textSpan('macro-chip chip-calories', String(Math.round(macros.calories))));
  for (const [name, value] of [['carbs', macros.carbs], ['protein', macros.protein], ['fat', macros.fat]] as const) {
    if (value !== null) row.append(textSpan(`macro-chip chip-${name}`, `${Math.round(value)}${name[0]}`));
  }
  return row;
}
