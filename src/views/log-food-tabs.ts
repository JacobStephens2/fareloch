import { foods, meals, recipes } from '../api';
import { watchEnteredFoodCache } from '../entered-food-cache';
import { mountFoodSearch, mountSavedFoodList } from '../food-search-session';
import { isGuestMode, localFoods } from '../local-db';
import { state } from '../state';
import { NutritionNotKnownError, FoodNotSavedError } from '../barcode-errors';
import { hasKnownCalories, holdsNothing } from '../known-nutrition';
import { phoneFoods } from '../phone-foods';
import type { Food, MealType, Recipe, UnknownProduct } from '../types';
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
  quickLog: (selection: MealSelection) => Promise<void>;
  recordEntry: (key: symbol, write: () => Promise<unknown>, failureMessage: string) => Promise<void>;
}) {
  const content = root.querySelector<HTMLElement>('#tab-content')!;
  const searchTab = root.querySelector<HTMLElement>('[data-tab="search"]')!;
  const openFood = (food: Food) => onSelect({ kind: 'food', food });
  // A saved Food without calories is looked up again before it can be logged.
  const selectFood = (food: Food) => {
    if (hasKnownCalories(food)) openFood(food);
    else if (food.barcode) void lookupBarcode(food.barcode, food);
    else enterFromLabel(food);
  };
  const selectRecipe = (recipe: Recipe) => onSelect({ kind: 'recipe', recipe });
  const search = mountFoodSearch(root, {
    kind: 'meal',
    isParentLive: isLive,
    foods,
    pack: phoneFoods,
    findEnteredFoods: foods.entered,
    findSavedFoods: foods.saved,
    savedRecipes: { find: recipes.savedMatches, onSelect: selectRecipe },
    onSelect: selectFood,
    onUnknownNutrition: enterFromLabel,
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
        onQuickLog: recipe => quickLog({ kind: 'recipe', recipe }),
      });
      return;
    }
    // The server's Recent Foods are all logged ones. A guest's also hold foods that were only saved.
    const wasLogged = (food: Food) => isGuestMode()
      ? localFoods.entered().some(entered => entered.id === food.id) : kind === 'recent';
    const actions = {
      onSelect: selectFood,
      onQuickLog: (food: Food) => quickLog({ kind: 'food', food }),
      // A food the user has logged at 0 before may be logged so again. Its row says what is not known.
      canQuickLog: (food: Food) => hasKnownCalories(food) || (holdsNothing(food) && wasLogged(food)),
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
        openFood(food);
      },
      onCancel: restoreList,
    });
  }

  function enterFromLabel(product: UnknownProduct) {
    if (!isLive()) return;
    const view = replaceView();
    function returnToSearch() {
      if (isLive() && current === view) showSearch();
    }
    view.dispose = mountLogFoodFormSession(content, {
      kind: 'custom', mealType, product, isParentLive: isLive,
      onCreated: food => {
        returnToSearch();
        openFood(food);
      },
      onCancel: returnToSearch,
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

  async function lookupBarcode(code: string, saved?: Food) {
    if (!isLive()) return;
    showBarcodeFeedback('div', 'loading-spinner', 'Looking up barcode...');

    let food: Food;
    try {
      ({ food } = await foods.barcode(code));
    } catch (error) {
      if (!isLive()) return;
      const product = error instanceof NutritionNotKnownError ? error.product : saved;
      if (product) enterFromLabel({ ...product, name: product.name || saved?.name || '' });
      else {
        showBarcodeFeedback('p', 'form-error', error instanceof FoodNotSavedError
          ? error.message : `No product found for barcode ${code}`);
      }
      return;
    }
    if (!isLive()) return;
    showBarcodeFeedback('p', 'text-muted', `Found: ${food.name}`);
    openFood(food);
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
