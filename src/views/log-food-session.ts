import { meals } from '../api';
import { navigate } from '../router';
import { state } from '../state';
import { isGuestMode } from '../local-db';
import { mountMealAddSession, type MealSelection } from './meal-add-session';
import { mountLogFoodTabs } from './log-food-tabs';
import { mountBarcodeScanner } from './barcode-scanner-session';
import { openPhotoLog } from './photo-log';
import { createMountedLifetime } from '../mounted-lifetime';
import type { MealType } from '../types';

export function mountLogFood(root: HTMLElement, date: string, mealType: MealType): () => void {
  let disposeMealAdd: (() => void) | undefined;
  let disposeTabs: (() => void) | undefined;
  let disposeScanner: (() => void) | undefined;
  let disposePhoto: (() => void) | undefined;
  let addedEntries = 0;
  let pendingWrites = 0;
  let finishing = false;
  const failedWritesWhileFinishing = new Map<string | symbol, string>();
  const pendingQuickLogs = new Set<string>();
  const routeHash = window.location.hash;
  const find = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;
  const { isLive: isMounted, signal, dispose } = createMountedLifetime(root, {
    ownedNodes: [...root.querySelectorAll(
      '#back-btn, #log-food-done, #log-food-count, #quick-log-feedback, #food-search, .tab, #tab-content, .photo-button, #scan-btn, #scanner-close, #scanner-container, #scanner-video, #food-detail-modal, #modal-food-name, #modal-close, #modal-body',
    )],
    cleanup: () => {
      disposeTabs?.();
      disposeMealAdd?.();
      disposeScanner?.();
      disposePhoto?.();
    },
  });
  const accountId = state.user?.id;
  const guest = isGuestMode();
  const isLive = () => isMounted() && window.location.hash === routeHash &&
    state.user?.id === accountId && isGuestMode() === guest;
  if (!isLive()) return dispose;

  function on<K extends keyof HTMLElementEventMap>(element: Element | null, type: K, handler: (event: HTMLElementEventMap[K]) => void) {
    element?.addEventListener(type, event => {
      if (isLive() && element && root.contains(element)) handler(event as HTMLElementEventMap[K]);
    }, { signal });
  }

  const tabs = mountLogFoodTabs(root, {
    isLive, signal, date, mealType, onSelect: showMealAdd, quickLog, recordEntry,
  });
  disposeTabs = tabs.dispose;
  disposeScanner = mountBarcodeScanner(root, { onBarcode: tabs.lookupBarcode, isParentLive: isLive });
  on(root.querySelector('.photo-button'), 'click', () => {
    if (finishing) return;
    find('scanner-close').click();
    disposePhoto?.();
    const key = Symbol();
    disposePhoto = openPhotoLog(root, date, mealType, isLive, (count, write) =>
      recordEntry(key, write, 'Could not add the reviewed foods.', count));
  });

  // Back button
  on(find('back-btn'), 'click', () => navigate('#/'));
  const done = find<HTMLButtonElement>('log-food-done');
  on(done, 'click', () => {
    if (finishing) return;
    finishing = true;
    if (pendingWrites > 0) {
      done.disabled = true;
      done.textContent = 'Saving…';
    }
    finishWhenReady();
  });

  function finishWhenReady() {
    if (!finishing || pendingWrites !== 0 || !isLive()) return;
    state.selectedDate = date;
    if (failedWritesWhileFinishing.size) {
      const failures = [...failedWritesWhileFinishing.values()].join(' ');
      state.mealLogNotice = `${failures} Open Log Food to retry.`;
    }
    navigate('#/');
  }

  async function recordEntry(key: string | symbol, write: () => Promise<unknown>, failureMessage: string, count = 1) {
    pendingWrites++;
    try {
      await write();
      failedWritesWhileFinishing.delete(key);
      if (isLive()) {
        addedEntries += count;
        find('log-food-count').textContent = `${addedEntries} ${addedEntries === 1 ? 'entry' : 'entries'} added`;
        if (guest) tabs.refreshEnteredFoods();
      }
    } catch (error) {
      if (finishing && isLive()) failedWritesWhileFinishing.set(key, failureMessage);
      throw error;
    } finally {
      pendingWrites--;
      finishWhenReady();
    }
  }

  async function quickLog(selection: MealSelection) {
    const { kind } = selection;
    const { id, name } = kind === 'food' ? selection.food : selection.recipe;
    const key = `${kind}:${id}`;
    if (pendingQuickLogs.has(key)) return;
    pendingQuickLogs.add(key);
    const feedback = find('quick-log-feedback');
    const identity = kind === 'food' ? { foodId: id } : { recipeId: id };
    const failureMessage = `Could not add ${name}.`;
    try {
      feedback.textContent = '';
      await recordEntry(key, () => meals.log({ date, mealType, ...identity, servings: 1 }), failureMessage);
      if (isLive()) feedback.textContent = ` · Added ${name}.`;
    } catch {
      if (isLive()) feedback.textContent = ` · ${failureMessage} Use + to retry.`;
    } finally {
      pendingQuickLogs.delete(key);
    }
  }

  function showMealAdd(selection: MealSelection) {
    if (!isLive()) return;
    disposeMealAdd?.();
    const { name } = selection.kind === 'food' ? selection.food : selection.recipe;
    const key = Symbol();
    disposeMealAdd = mountMealAddSession(find('food-detail-modal'), selection, date, mealType, isLive,
      data => recordEntry(key, () => meals.log(data), `Could not add ${name}.`));
  }

  return dispose;
}
