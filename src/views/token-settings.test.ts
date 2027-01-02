import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auth } from '../api';
import { setGuestMode } from '../local-db';
import { state } from '../state';
import { settingsView } from './settings';
import { deferred } from '../test/food-search-fixtures';

function show(guest = false) {
  setGuestMode(guest);
  const view = settingsView();
  document.body.innerHTML = `<div id="app">${view.html}</div>`;
  view.init();
}

const find = (id: string) => document.getElementById(id) as HTMLInputElement;
const token = { id: 12, name: '<i>Assistant</i>', access: 'write', createdAt: '2026-12-30', expiresAt: '2099-01-01', lastUsedAt: null };
const secret = 'fl_test_only';

beforeEach(async () => {
  localStorage.clear();
  setGuestMode(true);
  state.user = (await auth.me()).user;
  vi.stubGlobal('confirm', vi.fn(() => true));
});

afterEach(() => {
  document.body.replaceChildren();
  state.user = null;
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps guest Settings free of API tokens', () => {
  show(true);
  expect(find('api-tokens')).toBeNull();
});

it('creates, copies, dismisses and revokes a token without storing the credential', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ tokens: [] }))
    .mockResolvedValueOnce(Response.json({ token, secret }))
    .mockResolvedValueOnce(Response.json({ success: true }));
  vi.stubGlobal('fetch', fetch);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  show();
  find('manage-tokens').click();
  await vi.waitFor(() => expect(find('token-list').textContent).toContain('No API tokens'));
  expect(find('token-access').value).toBe('read');
  find('token-name').value = token.name;
  find('token-access').value = 'write';
  find('token-password').value = 'example-password';
  find('token-form').querySelector('button')!.click();
  await vi.waitFor(() => expect(find('token-secret').value).toBe(secret));
  expect(find('token-password').value).toBe('');
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
    name: token.name, access: 'write', currentPassword: 'example-password', expiresInDays: 90,
  });
  expect(find('token-list').textContent).toContain(token.name);
  expect(find('token-list').querySelector('i')).toBeNull();
  expect(JSON.stringify(localStorage)).not.toContain(secret);
  find('copy-token').click();
  expect(writeText).toHaveBeenCalledWith(secret);
  find('dismiss-token').click();
  expect(find('token-secret').value).toBe('');
  find('token-list').querySelector('button')!.click();
  await vi.waitFor(() => expect(find('token-list').textContent).toContain('No API tokens'));
  expect(fetch).toHaveBeenLastCalledWith('/api/tokens/12', expect.objectContaining({ method: 'DELETE' }));
  Reflect.deleteProperty(navigator, 'clipboard');
});

it('does not publish a delayed secret after leaving Settings', async () => {
  const pending = deferred<Response>();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ tokens: [] })).mockReturnValueOnce(pending.promise));
  show();
  find('manage-tokens').click();
  await vi.waitFor(() => expect(find('token-list').textContent).toContain('No API tokens'));
  find('token-name').value = 'Automation';
  find('token-password').value = 'password';
  find('token-form').querySelector('button')!.click();
  const oldSecret = find('token-secret');
  show();
  pending.resolve(Response.json({ token, secret }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(oldSecret.value).toBe('');
  expect(find('token-secret').value).toBe('');
});
