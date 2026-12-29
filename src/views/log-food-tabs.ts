import { foods, meals, recipes } from '../api';
import { watchEnteredFoodCache } from '../entered-food-cache';
import { mountFoodSearch, mountSavedFoodList } from '../food-search-session';
import { isGuestMode } from '../local-db';
import { state } from '../state';
import type { Food, MealType, Recipe } from '../types';
import { mountLogFoodFormSession } from './log-food-form-session';
import type { MealSelection } from './meal-add-session';
import { mountRecipeList } from './recipe-list-session';

type View = { dispose?: () => void };

export function mountLogFoodTabs(root: HTMLElement, {
  isLive, signal, date, mealType, onSelect, quickLog, recordEntry,
}: {
  isLive: () => boolean;
  signal: AbortSignal;
  date: string;
  mealType: MealType;
  onSelect: (selection: MealSelection) => void;
  quickLog: (kind: 'food' | 'recipe', item: Food | Recipe) => Promise<void>;
  recordEntry: (key: symbol, write: () => Promise<unknown>, failureMessage: string) => Promise<void>;
}) {
  const content = root.querySelector<HTMLElement>('#tab-content')!;
  const searchTab = root.querySelector<HTMLElement>('[data-tab="search"]')!;
  const selectFood = (food: Food) => onSelect({ kind: 'food', food });
  const selectRecipe = (recipe: Recipe) => onSelect({ kind: 'recipe', recipe });
  const search = mountFoodSearch(root, {
    kind: 'meal',
    isParentLive: isLive,
    foods,
    findEnteredFoods: foods.entered,
    savedRecipes: { find: recipes.savedMatches, onSelect: selectRecipe },
    onSelect: selectFood,
    onQueryInput: showSearch,
  });
  watchEnteredFoodCache(search.refreshEnteredFoods, signal);
  if (!isGuestMode() && state.user?.id !== undefined) {
    recipes.observeSaved(search.refreshRecipes, signal, isLive);
    void foods.refreshEntered();
  }

  // Barcode feedback can own the content while the displaced tab stays highlighted.
  const searchView = { dispose: () => search.setActive(false) };
  let current: View = searchView;

  function replaceView(next: View = {}) {
    current.dispose?.();
    current = next;
    return next;
  }

  function highlight(tab: HTMLElement) {
    root.querySelector('.tab.active')?.classList.remove('active');
    tab.classList.add('active');
  }

  function showSearch() {
    if (!isLive() || current === searchView) return;
    highlight(searchTab);
    replaceView(searchView);
    search.setActive(true);
  }

  function showList(kind: 'recipes' | 'recent' | 'custom') {
    const view = replaceView();
    const host = document.createElement('div');
    content.replaceChildren(host);
    if (kind === 'recipes') {
      host.className = 'food-list';
      view.dispose = mountRecipeList(host, {
        kind: 'meal', read: recipes.list, onSelect: selectRecipe, isParentLive: isLive,
        onQuickLog: recipe => quickLog('recipe', recipe),
      });
      return;
    }
    const actions = {
      onSelect: selectFood,
      onQuickLog: (food: Food) => quickLog('food', food),
      isParentLive: isLive,
    };
    view.dispose = mountSavedFoodList(host, kind === 'recent'
      ? { ...actions, kind, read: foods.recent }
      : { ...actions, kind, read: foods.custom, onCreate: showCustomFood });
  }

  function showCustomFood() {
    const view = replaceView();
    function restoreList() {
      if (isLive() && current === view) showList('custom');
    }
    view.dispose = mountLogFoodFormSession(content, {
      kind: 'custom', mealType, isParentLive: isLive,
      onCreated: food => {
        restoreList();
        selectFood(food);
      },
      onCancel: restoreList,
    });
  }

  function showQuickAdd() {
    const view = replaceView();
    const key = Symbol();
    view.dispose = mountLogFoodFormSession(content, {
      kind: 'quick', date, mealType, isParentLive: isLive,
      quickLog: data => recordEntry(key, () => meals.quickLog(data), 'Could not save a Quick Add entry.'),
      onSaved: () => {
        if (isLive() && current === view) showQuickAdd();
      },
    });
  }

  for (const tab of root.querySelectorAll<HTMLElement>('.tab')) {
    tab.addEventListener('click', () => {
      if (!isLive()) return;
      const kind = tab.dataset.tab;
      if (kind === 'search') return showSearch();
      highlight(tab);
      if (kind === 'quick') showQuickAdd();
      else if (kind === 'recipes' || kind === 'recent' || kind === 'custom') showList(kind);
    }, { signal });
  }

  function showBarcodeFeedback(tag: 'div' | 'p', className: string, message: string) {
    replaceView();
    const feedback = document.createElement(tag);
    feedback.className = className;
    feedback.textContent = message;
    content.replaceChildren(feedback);
  }

  async function lookupBarcode(code: string) {
    if (!isLive()) return;
    showBarcodeFeedback('div', 'loading-spinner', 'Looking up barcode...');

    let food: Food;
    try {
      ({ food } = await foods.barcode(code));
    } catch {
      if (!isLive()) return;
      showBarcodeFeedback('p', 'form-error', `No product found for barcode ${code}`);
      return;
    }
    if (!isLive()) return;
    showBarcodeFeedback('p', 'text-muted', `Found: ${food.name}`);
    selectFood(food);
  }

  search.setActive(true);
  root.querySelector<HTMLInputElement>('#food-search')!.focus();
  return {
    lookupBarcode,
    refreshEnteredFoods: search.refreshEnteredFoods,
    dispose() {
      current.dispose?.();
      search.dispose();
    },
  };
}
