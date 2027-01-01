import { maxContext, type PhotoAccess, type PhotoItem } from '../../server/src/photo-contract';
import { getToken, request } from '../api-request';
import { createMountedLifetime } from '../mounted-lifetime';
import { state, formatDate } from '../state';
import { isGuestMode } from '../local-db';
import type { MealType } from '../types';
import { photoReview } from './photo-review';

export function cameraButton(label: string) {
  return `<button type="button" class="photo-button btn-icon" aria-label="${label}" title="${label}">
    <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
      <path d="M4 6.5h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2Z"/>
      <circle cx="12" cy="13" r="4"/>
    </svg></button>`;
}

export async function resizePhoto(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const ratio = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    const context = canvas.getContext('2d')!;
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally { URL.revokeObjectURL(url); }
}

export function openPhotoLog(root: HTMLElement, date: string, mealType: MealType, parentLive: () => boolean,
  record: (count: number, write: () => Promise<unknown>) => Promise<void>) {
  const owner = state.user?.id;
  const token = getToken();
  if (!owner || isGuestMode() || !parentLive()) return () => {};
  const dialog = document.createElement('dialog');
  const meal = mealType[0].toUpperCase() + mealType.slice(1);
  dialog.className = 'photo-log';
  dialog.setAttribute('aria-labelledby', 'photo-title');
  dialog.innerHTML = `
    <header><div><small>${meal} · ${formatDate(date)}</small><h2 id="photo-title">Log from photo</h2></div>
      <button type="button" id="photo-reference" hidden aria-label="View full photo and edit note"><img alt=""></button>
      <button class="btn-icon" aria-label="Close" id="photo-close">&times;</button></header>
    <form>
      <p id="photo-access" class="photo-help">Checking availability…</p>
      <div class="photo-actions">
        <button type="button" class="btn btn-outline" id="verify-again" hidden>Resend email</button>
        <button type="button" class="btn btn-outline" id="check-access" hidden>Check again</button>
      </div>
      <fieldset id="photo-controls" hidden>
        <p class="photo-help" id="photo-tip">Fit the whole plate in the frame. You can add a note and review portions before logging.</p>
        <img hidden class="photo-preview" alt="Food to analyze">
        <div class="photo-actions">
          <button type="button" class="btn btn-outline" id="photo-take">Take photo</button>
          <button type="button" class="btn btn-outline" id="photo-pick">Choose photo</button>
        </div>
        <input hidden type="file" accept="image/*" capture="environment" id="photo-camera">
        <input hidden type="file" accept="image/*" id="photo-file">
        <div id="photo-context" hidden>
          <label>Anything to add? (optional)
            <textarea maxlength="${maxContext}" rows="2" placeholder="I ate half and used a tablespoon of olive oil."></textarea>
          </label>
          <p class="photo-help">OpenAI receives the photo and note. Fareloch removes location metadata and discards the photo after review.
            The administrator receives your email address, usage and costs. <a target="_blank" rel="noopener noreferrer" href="https://developers.openai.com/api/docs/guides/your-data">OpenAI retention policy</a></p>
          <button type="button" id="analyze" class="btn btn-primary btn-block">Analyze photo</button>
        </div>
      </fieldset>
      <p role="status" id="photo-status"></p>
      <fieldset id="photo-review" hidden>
        <h3>Review your food</h3>
        <p class="photo-help">Check portions and ingredients. Adjust an amount to update its nutrition, or tap the photo to revise your note.</p>
        <div id="photo-items"></div>
        <button type="button" id="photo-add" class="btn btn-outline btn-block">+ Add missing food</button>
        <footer><output></output><button id="photo-save" class="btn btn-primary btn-block">Add to ${meal}</button></footer>
      </fieldset>
    </form>`;
  root.append(dialog);
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const button = (id: string) => get<HTMLButtonElement>('#' + id);
  const controls = get<HTMLFieldSetElement>('#photo-controls');
  const review = get<HTMLFieldSetElement>('#photo-review');
  const status = get('#photo-status');
  const access = get('#photo-access');
  const preview = get<HTMLImageElement>('.photo-preview');
  const thumbnail = get<HTMLImageElement>('#photo-reference img');
  const note = get<HTMLTextAreaElement>('textarea');
  const analyze = button('analyze');
  const save = button('photo-save');
  const draft = photoReview(get('#photo-items'), get('output'), button('photo-add'), save);
  let requestId = '';
  let saving = false;
  const lifetime = createMountedLifetime(dialog, {
    ownedNodes: [controls, review, preview, analyze, save],
    cleanup() {
      preview.removeAttribute('src');
      thumbnail.removeAttribute('src');
      note.value = '';
      draft.replace([]);
      dialog.remove();
    },
  });
  const live = () => lifetime.isLive() && parentLive() && owner === state.user?.id && !isGuestMode() && token === getToken();
  const signal = lifetime.signal;
  const showError = (error: unknown) => {
    if (live()) status.textContent = error instanceof Error ? error.message : 'Please try again.';
  };
  function busy(active: boolean) { controls.disabled = review.disabled = active; }
  button('photo-close').onclick = () => { if (!saving) lifetime.dispose(); };
  button('photo-reference').onclick = () => dialog.scrollTo({ top: 0 });
  dialog.oncancel = event => { event.preventDefault(); if (!saving) lifetime.dispose(); };
  dialog.showModal();

  async function checkAccess() {
    if (!live()) return;
    const retry = button('check-access');
    const resend = button('verify-again');
    retry.hidden = resend.hidden = true;
    try {
      const info = await request<PhotoAccess>('/photos/access', { signal }, live);
      if (!live()) return;
      const reset = new Date(info.reset).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
      access.textContent = info.blocked
        ? info.blocked + (/limit|budget/.test(info.blocked) ? ' Resets ' + reset + '.' : '')
        : `${info.remaining} ${info.remaining === 1 ? 'analysis' : 'analyses'} left today. Resets ${reset}.`;
      retry.hidden = !info.blocked;
      resend.hidden = info.verified;
      controls.hidden = !!info.blocked && !preview.hasAttribute('src');
      analyze.disabled = !!info.blocked;
    } catch {
      if (!live()) return;
      access.textContent = 'Connect to the internet to analyze a photo.';
      retry.hidden = false;
    }
  }
  button('check-access').onclick = () => void checkAccess();
  button('verify-again').onclick = async () => {
    if (!live()) return;
    button('verify-again').disabled = true;
    try {
      await request('/auth/resend-verification', { method: 'POST', signal }, live);
      if (live()) status.textContent = 'Check your inbox, then tap Check again.';
    } catch (error) { showError(error); }
    finally { if (live()) button('verify-again').disabled = false; }
  };
  void checkAccess();

  for (const [trigger, selector] of [['photo-take', '#photo-camera'], ['photo-pick', '#photo-file']]) {
    const input = get<HTMLInputElement>(selector);
    button(trigger).onclick = () => { if (live()) input.click(); };
    input.onchange = async () => {
      const file = input.files?.[0];
      input.value = '';
      if (!live() || !file || controls.disabled) return;
      busy(true);
      status.textContent = 'Preparing photo…';
      try {
        const url = await resizePhoto(file);
        if (!live()) return;
        preview.src = url;
        thumbnail.src = url;
        get('#photo-tip').hidden = true;
        button('photo-reference').hidden = true;
        preview.hidden = get('#photo-context').hidden = false;
        review.hidden = true;
        requestId = '';
        draft.replace([]);
        analyze.textContent = 'Analyze photo';
        status.textContent = '';
      } catch { showError(new Error('Choose an image your device can open or take another photo.')); }
      finally { if (live()) busy(false); }
    };
  }

  analyze.onclick = async () => {
    if (!live() || controls.disabled || analyze.disabled || !preview.hasAttribute('src')) return;
    const id = crypto.randomUUID();
    busy(true);
    analyze.textContent = 'Analyzing…';
    status.textContent = 'Estimating foods and portions…';
    try {
      const { items } = await request<{ items: PhotoItem[] }>('/photos/analyze', {
        method: 'POST', signal, body: JSON.stringify({ requestId: id, image: preview.src, context: note.value }),
      }, live);
      if (!live()) return;
      requestId = id;
      button('photo-reference').hidden = false;
      review.hidden = false;
      draft.replace(items);
      status.textContent = items.length ? '' : 'No food recognized. Try a new photo or add a food below.';
      (items.length ? review : status).scrollIntoView({ block: 'start' });
    } catch (error) { showError(error); }
    finally {
      if (live()) {
        analyze.textContent = 'Reanalyze · uses 1 analysis';
        busy(false);
        analyze.disabled = true;
        void checkAccess();
      }
    }
  };

  get('form').onsubmit = async event => {
    event.preventDefault();
    if (!live() || review.disabled || !requestId || saving) return;
    const items = draft.items();
    if (!items.length) return;
    saving = true;
    busy(true);
    button('photo-close').disabled = true;
    save.textContent = 'Saving…';
    status.textContent = '';
    try {
      await record(items.length, () => request('/photos/confirm', {
        method: 'POST', body: JSON.stringify({ requestId, date, mealType, items }),
      }, live));
      lifetime.dispose();
    } catch (error) {
      if (!live()) return;
      saving = false;
      busy(false);
      button('photo-close').disabled = false;
      save.textContent = 'Retry adding to ' + meal;
      showError(error);
      status.scrollIntoView({ block: 'nearest' });
    }
  };
  return lifetime.dispose;
}
