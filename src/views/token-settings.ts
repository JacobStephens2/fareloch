import { API_BASE, request } from '../api-request';
import type { createMountedLifetime } from '../mounted-lifetime';

interface ApiToken {
  id: number;
  name: string;
  access: 'read' | 'write';
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

export const tokenSettings = `
  <section id="api-tokens" class="settings-section">
    <h3>API tokens</h3>
    <p>Connect an agent to your Fareloch account. Give each agent its own token so you can revoke access separately.</p>
    <p><a href="${API_BASE}/../about/#install" target="_blank" rel="noopener">Install the skill</a> ·
      <a href="${API_BASE}/../agents.md" target="_blank" rel="noopener">Agent guide</a> ·
      <a href="${API_BASE}/openapi.json" target="_blank" rel="noopener">OpenAPI</a></p>
    <button id="manage-tokens" class="btn btn-outline btn-block" aria-expanded="false" aria-controls="token-panel">Manage API tokens</button>
    <div id="token-panel" hidden>
      <div id="token-list"></div>
      <form id="token-form">
        <div class="form-group">
          <label for="token-name">Token name</label>
          <input id="token-name" required maxlength="80" placeholder="Meal planner" autocomplete="off" />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label for="token-access">Access</label>
            <select id="token-access">
              <option value="read">Read only</option>
              <option value="write">Read and write</option>
            </select>
          </div>
          <div class="form-group">
            <label for="token-days">Expires in</label>
            <select id="token-days">
              <option value="30">30 days</option><option value="90" selected>90 days</option><option value="365">365 days</option>
            </select>
          </div>
        </div>
        <p>Both levels can read your profile, health data and exports. Write access also allows edits and deletions. Tokens keep working after logout. Changing or resetting your password revokes them all.</p>
        <div class="form-group">
          <label for="token-password">Current password</label>
          <input id="token-password" type="password" required autocomplete="current-password" />
        </div>
        <button class="btn btn-primary btn-block" type="submit">Create token</button>
      </form>
      <div id="token-result" class="form-group" hidden>
        <label for="token-secret">Copy your token now</label>
        <p>This is the only time you can see it. Save it in your agent’s secret store.</p>
        <textarea readonly rows="3" id="token-secret" spellcheck="false" autocomplete="off"></textarea>
        <div class="form-row">
          <button id="copy-token" class="btn btn-primary">Copy token</button>
          <button id="dismiss-token" class="btn btn-outline">Done</button>
        </div>
      </div>
      <div id="token-status" role="status"></div>
    </div>
  </section>`;

export function mountTokenSettings(root: HTMLElement, { signal, isLive }: ReturnType<typeof createMountedLifetime>) {
  const find = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;
  const manage = find<HTMLButtonElement>('manage-tokens');
  const panel = find('token-panel');
  const list = find('token-list');
  const form = find<HTMLFormElement>('token-form');
  const submit = form.querySelector('button')!;
  const result = find('token-result');
  const secret = find<HTMLTextAreaElement>('token-secret');
  const password = find<HTMLInputElement>('token-password');
  const status = find('token-status');
  let tokens: ApiToken[] = [];
  let busy = false;

  function clearSecret() {
    password.value = '';
    secret.value = '';
    result.hidden = true;
    form.hidden = false;
    status.textContent = '';
  }
  signal.addEventListener('abort', clearSecret, { once: true });

  function renderTokens() {
    list.replaceChildren();
    if (!tokens.length) list.textContent = 'No API tokens yet.';
    const date = (iso: string) => new Date(iso).toLocaleDateString();
    for (const token of tokens) {
      const row = document.createElement('div');
      row.className = 'token-row';
      const details = document.createElement('div');
      const heading = document.createElement('strong');
      heading.textContent = token.name;
      const expired = Date.parse(token.expiresAt) <= Date.now();
      const meta = document.createElement('small');
      meta.textContent = [
        token.access === 'write' ? 'Read and write' : 'Read only',
        `Created ${date(token.createdAt)}`,
        `${expired ? 'Expired' : 'Expires'} ${date(token.expiresAt)}`,
        token.lastUsedAt ? `Last used ${new Date(token.lastUsedAt).toLocaleString()}` : 'Never used',
      ].join(' · ');
      details.append(heading, meta);
      const revoke = document.createElement('button');
      revoke.className = 'btn btn-outline btn-sm';
      revoke.textContent = 'Revoke';
      revoke.setAttribute('aria-label', `Revoke ${token.name}`);
      revoke.dataset.id = String(token.id);
      row.append(details, revoke);
      list.append(row);
    }
  }

  async function run(action: () => Promise<void>) {
    if (!isLive() || busy) return;
    busy = true;
    manage.disabled = submit.disabled = true;
    status.textContent = 'Working…';
    try {
      await action();
      if (isLive()) status.textContent = '';
    } catch (error) {
      if (isLive()) status.textContent = error instanceof Error ? error.message : 'Unable to manage tokens.';
    } finally {
      busy = false;
      if (isLive()) manage.disabled = submit.disabled = false;
    }
  }

  manage.addEventListener('click', () => {
    if (!isLive() || busy) return;
    clearSecret();
    panel.hidden = !panel.hidden;
    manage.setAttribute('aria-expanded', String(!panel.hidden));
    manage.textContent = panel.hidden ? 'Manage API tokens' : 'Close token settings';
    if (panel.hidden) return;
    list.replaceChildren();
    tokens = [];
    void run(async () => {
      const saved = await request<{ tokens: ApiToken[] }>('/tokens', { cache: 'no-store' }, isLive);
      if (!isLive()) return;
      tokens = saved.tokens;
      renderTokens();
    });
  }, { signal });

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (panel.hidden || form.hidden) return;
    void run(async () => {
      const body = JSON.stringify({
        name: find<HTMLInputElement>('token-name').value.trim(),
        access: find<HTMLSelectElement>('token-access').value,
        expiresInDays: Number(find<HTMLSelectElement>('token-days').value),
        currentPassword: password.value,
      });
      password.value = '';
      const created = await request<{ token: ApiToken; secret: string }>('/tokens', { method: 'POST', body }, isLive);
      if (!isLive()) return;
      form.reset();
      tokens.unshift(created.token);
      renderTokens();
      secret.value = created.secret;
      result.hidden = false;
      form.hidden = true;
      secret.focus();
      secret.select();
    });
  }, { signal });

  find('copy-token').addEventListener('click', async () => {
    if (!isLive() || !secret.value) return;
    secret.select();
    try {
      await navigator.clipboard.writeText(secret.value);
      if (isLive() && !result.hidden) status.textContent = 'Copied.';
    } catch {
      if (isLive() && !result.hidden) status.textContent = 'Copy the selected token manually.';
    }
  }, { signal });
  find('dismiss-token').addEventListener('click', clearSecret, { signal });

  list.addEventListener('click', event => {
    const button = event.target;
    if (!isLive() || busy || !(button instanceof HTMLButtonElement) || !list.contains(button)) return;
    const token = tokens.find(item => item.id === Number(button.dataset.id));
    if (!token || !confirm(`Revoke “${token.name}”? Its agent will lose access immediately.`)) return;
    void run(async () => {
      await request(`/tokens/${token.id}`, { method: 'DELETE' }, isLive);
      if (!isLive()) return;
      if (tokens[0] === token) clearSecret();
      tokens = tokens.filter(item => item !== token);
      renderTokens();
    });
  }, { signal });
}
