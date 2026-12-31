import type { Recipe } from '../types';
import { isGuestMode } from '../local-db';
import { recipeNotKnownText } from '../known-nutrition';
import { textSpan } from './food-search-text';
import { createMountedLifetime } from '../mounted-lifetime';
import { appendQuickLogButton } from './quick-log-button';

const recipeNameCollator = new Intl.Collator(undefined, { sensitivity: 'base' });

function recipeAddedAt(createdAt: Recipe['created_at']): number {
  if (!createdAt) return -Infinity;
  // SQLite's datetime('now') returns UTC without a timezone suffix.
  const timestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(createdAt)
    ? `${createdAt.replace(' ', 'T')}Z`
    : createdAt;
  const time = Date.parse(timestamp);
  return Number.isFinite(time) ? time : -Infinity;
}

export function renderRecipeRow(row: HTMLElement, recipe: Recipe) {
  row.classList.add('food-item', 'recipe-item');
  const content = document.createElement('span');
  content.className = 'recipe-item-content';
  const info = document.createElement('span');
  info.className = 'food-item-info';
  const servings = `${recipe.total_servings} ${recipe.serving_unit || 'serving'}${recipe.total_servings !== 1 ? 's' : ''}`;
  const detail = recipe.manual_calories != null
    ? 'Manual macros'
    : `${recipe.ingredientCount} ingredient${recipe.ingredientCount !== 1 ? 's' : ''}`;
  info.append(textSpan('food-item-name', recipe.name), textSpan('food-serving', `${detail} · ${servings}`));
  if (recipe.ingredientsNotKnown) info.append(textSpan('food-serving food-not-known', recipeNotKnownText));
  const macros = document.createElement('span');
  macros.className = 'food-item-macros';
  macros.append(
    textSpan('macro-chip chip-calories', String(recipe.perServing.calories)),
    textSpan('macro-chip chip-carbs', `${recipe.perServing.carbsG}c`),
    textSpan('macro-chip chip-protein', `${recipe.perServing.proteinG}p`),
    textSpan('macro-chip chip-fat', `${recipe.perServing.fatG}f`),
  );
  content.append(info, macros);
  row.append(content);
}

// Each connected, exclusively owned host gets one read and one permanent lifetime.
export function mountRecipeList(host: HTMLElement, { kind, read, onSelect, onQuickLog, isParentLive = () => true }: {
  read: (isViewCurrent: () => boolean) => Promise<{ recipes: Recipe[] }>;
  onSelect: (recipe: Recipe) => void;
  isParentLive?: () => boolean;
} & ({ kind: 'manage'; onQuickLog?: never } | { kind: 'meal'; onQuickLog?: (recipe: Recipe) => Promise<void> })): () => void {
  const { isLive: isMounted, signal, dispose } = createMountedLifetime(host);
  const isLive = () => isMounted() && isParentLive();

  async function load() {
    if (!isLive()) return;
    host.innerHTML = '<div class="loading-spinner">Loading...</div>';
    try {
      const guest = isGuestMode();
      const { recipes } = await read(isLive);
      if (!isLive()) return;
      if (!recipes.length) {
        host.innerHTML = kind === 'manage'
          ? '<p class="text-muted">No recipes yet. Create one to save your favorite meals!</p>'
          : '<p class="text-muted">No recipes yet. <a href="#/recipes">Create one</a></p>';
        return;
      }
      host.replaceChildren();
      const rows = recipes.map(recipe => {
        const row = document.createElement('div');
        renderRecipeRow(row, recipe);
        const isCurrent = () => isLive() && host.contains(row);
        row.addEventListener('click', () => {
          if (isCurrent()) onSelect(recipe);
        }, { signal });
        if (onQuickLog) appendQuickLogButton(row, recipe.name, () => onQuickLog(recipe), isCurrent, signal);
        return { recipe, row, addedAt: guest ? -Infinity : recipeAddedAt(recipe.created_at) };
      });

      function orderRows(byName: boolean) {
        rows.sort((a, b) => {
          const nameOrder = byName ? recipeNameCollator.compare(a.recipe.name, b.recipe.name) : 0;
          if (nameOrder) return nameOrder;
          return a.addedAt === b.addedAt ? b.recipe.id - a.recipe.id : b.addedAt - a.addedAt;
        });
        host.append(...rows.map(({ row }) => row));
      }

      if (kind === 'manage') {
        const field = document.createElement('div');
        field.className = 'form-group';
        field.innerHTML = `
          <label for="recipe-sort">Sort by</label>
          <select id="recipe-sort">
            <option value="recent">Recently added</option>
            <option value="name">Name (A–Z)</option>
          </select>
        `;
        const sort = field.querySelector('select')!;
        host.append(field);
        const sortLifetime = createMountedLifetime(field, { ownedNodes: [sort] });
        signal.addEventListener('abort', sortLifetime.dispose, { once: true });
        sort.addEventListener('change', () => {
          if (isLive() && sortLifetime.isLive()) orderRows(sort.value === 'name');
        }, { signal: sortLifetime.signal });
      }
      orderRows(false);
    } catch {
      if (isLive()) host.innerHTML = '<p class="form-error">Failed to load recipes</p>';
    }
  }

  void load();
  return dispose;
}
