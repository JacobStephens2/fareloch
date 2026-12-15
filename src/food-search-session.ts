import type { ExternalFood, Food, Recipe } from './types';
import type { foods as foodOperations } from './api';
import { textSpan } from './views/food-search-text';
import { createMountedLifetime } from './mounted-lifetime';
import { appendQuickLogButton } from './views/quick-log-button';
import { renderRecipeRow } from './views/recipe-list-session';

export interface FoodSearchResult {
  foods: Food[];
  external: ExternalFood[];
}

type Source = 'search' | 'default' | null;
type FoodSearchSnapshot = { query: string; source: Source } & (
  | { status: 'ready' | 'partial'; result: FoodSearchResult }
  | { status: 'inactive' | 'idle' | 'local' | 'debouncing' | 'loading' | 'error'; result: null }
);

function createFoodSearchSession({ search, loadDefault, showLocalResults, onChange }: {
  search: (query: string, onSaved: (foods: Food[]) => void) => Promise<FoodSearchResult>;
  loadDefault?: () => Promise<FoodSearchResult>;
  showLocalResults: boolean;
  onChange: (snapshot: FoodSearchSnapshot) => void;
}) {
  let query = '';
  let active = false;
  let disposed = false;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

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

  function resume() {
    if (!active) {
      publish('inactive', null);
    } else if (query.length >= 2) {
      const current = revision;
      publish('debouncing', 'search');
      timer = setTimeout(() => { void load('search', current); }, 400);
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
export function mountFoodSearch(root: HTMLElement, { kind, foods, findEnteredFoods, savedRecipes, onSelect, onQueryInput, isParentLive = () => true }: {
  kind: Presentation;
  foods: Pick<typeof foodOperations, 'search' | 'recent' | 'saveExternal'>;
  findEnteredFoods?: (query: string) => Food[];
  savedRecipes?: { find: (query: string) => Recipe[]; onSelect: (recipe: Recipe) => void };
  onSelect: (food: Food) => void;
  onQueryInput?: () => void;
  isParentLive?: () => boolean;
}) {
  const input = root.querySelector<HTMLInputElement>(kind === 'meal' ? '#food-search' : '#ing-search')!;
  const host = root.querySelector<HTMLElement>(kind === 'meal' ? '#tab-content' : '#ing-results')!;
  const resultSets = new Map<HTMLElement, () => void>();
  let localSearch: LocalSearchResults | undefined;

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
    try {
      const { food } = await foods.saveExternal(external);
      if (isLive()) onSelect(food);
    } catch {
      if (isLive()) alert('Failed to save food');
    }
  }

  function renderResults(set: ResultSetRender, { foods, external }: FoodSearchResult, enteredIds?: Set<number>, hasLocalMatches = false) {
    const { target } = set;
    const saved = enteredIds?.size ? foods.filter(food => !enteredIds.has(food.id)) : foods;
    if (kind === 'meal' && saved.length) target.append(textHeading('Saved Foods'));
    if (saved.length) appendRows(saved, set);
    if (kind === 'meal' && external.length) target.append(textHeading('External Results'));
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
      } else if (kind === 'meal' && (snapshot.status === 'loading' || snapshot.status === 'debouncing')) {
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

  function renderOnline(results: LocalSearchResults) {
    if (results.online.parentNode !== host) {
      retireResultSet(results.online);
      results.online = document.createElement('div');
      host.append(results.online);
    }
    const enteredIds = results.entered.parentNode === host ? results.enteredIds : undefined;
    const hasRecipes = results.recipes.parentNode === host && results.hasRecipeMatches;
    renderStatus(results.online, results.snapshot, enteredIds, Boolean(enteredIds?.size) || hasRecipes);
  }

  function hasSearchSection({ entered, recipes, online }: LocalSearchResults) {
    return entered.parentNode === host || recipes.parentNode === host || online.parentNode === host;
  }

  function render(snapshot: FoodSearchSnapshot) {
    if (!isLive()) return;
    input.classList.toggle('searching', snapshot.status === 'debouncing' || snapshot.status === 'partial' ||
      (snapshot.status === 'loading' && snapshot.source === 'search'));
    if (snapshot.source === 'search' && (findEnteredFoods || savedRecipes)) {
      let results = localSearch;
      if (!results || !hasSearchSection(results) || snapshot.status === 'debouncing' || snapshot.status === 'local') {
        // The local rows stay attached as the online request publishes its progress and results.
        retireResultSets();
        const entered = document.createElement('div');
        const recipes = document.createElement('div');
        const online = document.createElement('div');
        localSearch = results = { snapshot, entered, recipes, online, enteredIds: new Set(), hasRecipeMatches: false };
        host.replaceChildren(entered, recipes, online);
        renderEntered(results);
        renderRecipes(results);
      }
      results.snapshot = snapshot;
      renderOnline(results);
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
      if (!isLive() || localSearch?.entered.parentNode !== host) return;
      renderEntered(localSearch);
      renderOnline(localSearch);
    },
    refreshRecipes() {
      if (!isLive() || localSearch?.recipes.parentNode !== host) return;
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
        const row = resultRow(food, 'meal', false);
        const isCurrent = () => isLive() && host.contains(row);
        row.addEventListener('click', () => {
          if (isCurrent()) options.onSelect(food);
        }, { signal });
        const { onQuickLog } = options;
        if (onQuickLog) appendQuickLogButton(row, food.name, () => onQuickLog(food), isCurrent, signal);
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

function resultRow(food: Food | ExternalFood, kind: Presentation, showSource: boolean) {
  const detail = 'serving_size' in food ? {
    serving: `${food.serving_size}${food.serving_unit}${savedMeasureSuffix(food.measures)}`,
    carbs: food.carbs_g, protein: food.protein_g, fat: food.fat_g,
  } : {
    serving: `${food.servingSize}${food.servingUnit}${measureCountSuffix(food.measures?.length ?? 0)}`,
    carbs: food.carbsG, protein: food.proteinG, fat: food.fatG,
  };
  const item = document.createElement('div');
  item.className = kind === 'meal' ? 'food-item' : 'food-item food-item-sm';
  const info = document.createElement('div');
  info.className = 'food-item-info';
  const serving = textSpan('food-serving', showSource ? `${detail.serving} · ` : detail.serving);
  if (showSource) serving.append(sourceLabel(food.source));
  if (kind === 'ingredient') serving.append(document.createTextNode(` · ${Math.round(food.calories)} kcal`));
  info.append(
    textSpan('food-item-name', kind === 'ingredient' && food.brand ? `${food.name} (${food.brand})` : food.name),
    ...(kind === 'meal' && food.brand ? [textSpan('food-brand', food.brand)] : []),
    serving,
  );
  item.append(info, macroChips({ ...detail, calories: kind === 'meal' ? food.calories : undefined }));
  return item;
}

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

function macroChips(macros: { calories?: number; carbs: number; protein: number; fat: number }): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'food-item-macros';
  if (macros.calories !== undefined) row.append(textSpan('macro-chip chip-calories', String(Math.round(macros.calories))));
  row.append(
    textSpan('macro-chip chip-carbs', `${Math.round(macros.carbs)}c`),
    textSpan('macro-chip chip-protein', `${Math.round(macros.protein)}p`),
    textSpan('macro-chip chip-fat', `${Math.round(macros.fat)}f`),
  );
  return row;
}
