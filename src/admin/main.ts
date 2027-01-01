import Chart from 'chart.js/auto';
import type { PhotoReport, PhotoUsage } from '../../server/src/photo-contract';
import { csv, dailyUsage, historyValues, money, selectUsage, stats } from './metrics';

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const field = (id: string) => el<HTMLInputElement>(id);
const account = el<HTMLSelectElement>('account');
let report: PhotoReport;
let emails = new Map<number, string>();
let chart: Chart | undefined;
let limit = 50;

function showLogin() {
  el('report').hidden = el('logout').hidden = true;
  el('login').hidden = false;
}

async function api(path: string, method = 'GET', body?: object) {
  const response = await fetch('/api/photo-admin/' + path, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body), cache: 'no-store',
  });
  if (response.status === 401) {
    showLogin();
    throw new Error('');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result;
}

function action(fn: () => Promise<void>) {
  return async (event?: Event) => {
    event?.preventDefault();
    el('error').textContent = '';
    const button = event?.currentTarget as HTMLButtonElement | undefined;
    if (button) button.disabled = true;
    try { await fn(); }
    catch (error) {
      el('error').textContent = error instanceof Error ? error.message : 'Check your connection and try again.';
      window.scrollTo(0, 0);
    } finally { if (button) button.disabled = false; }
  };
}

async function load() {
  report = await api('report');
  emails = new Map(report.accounts.map(a => [a.id, a.email]));
  const previous = account.value;
  account.replaceChildren(new Option('All accounts', ''), ...report.accounts.map(a => new Option(a.email, String(a.id))));
  account.value = previous;
  el('updated').textContent = 'Updated ' + new Date(report.now).toLocaleString();
  const { daily, monthlyCents, warningPercent } = report.limits;
  field('daily').value = String(daily);
  field('monthly').value = (monthlyCents / 100).toFixed(2);
  field('warning').value = String(warningPercent);
  const monthly = stats(report.usage.filter(r => r.time.startsWith(report.now.slice(0, 7))));
  const cap = monthlyCents * 10000;
  el('budget').textContent = money(monthly.cost) + ' of ' + money(cap);
  document.querySelector('progress')!.value = Math.min(1, (monthly.cost + monthly.held) / cap);
  const now = new Date(report.now);
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  el('held').textContent = money(monthly.held) + ' reserved · Resets ' + reset.toLocaleString();
  el('login').hidden = true;
  el('report').hidden = el('logout').hidden = false;
  render();
}

function filtered() {
  return selectUsage(report, account.value, field('exclude').checked, field('from').value, field('to').value);
}

function appendRow(body: HTMLElement, values: (string | number | null | HTMLElement)[]) {
  const tr = document.createElement('tr');
  for (const value of values) {
    const td = document.createElement('td');
    td.append(value instanceof HTMLElement ? value : String(value ?? '—'));
    tr.append(td);
  }
  body.append(tr);
}

function render() {
  const { accounts, rows } = filtered();
  const today = report.now.slice(0, 10);
  el('summary').replaceChildren();
  const periods = [
    ['Today', today], ['This month', today.slice(0, 7)],
    [field('from').value || field('to').value ? 'Selected dates' : 'All time', ''],
  ];
  for (const [label, prefix] of periods) {
    const data = stats(rows.filter(r => r.time.startsWith(prefix)));
    const card = document.createElement('article');
    card.className = 'panel';
    card.innerHTML = `<h2>${label}</h2><strong>${money(data.cost)}</strong>
      <p>${data.count} ${data.count === 1 ? 'analysis' : 'analyses'} · ${data.users} ${data.users === 1 ? 'user' : 'users'}</p>
      <p>${data.average} per analysis</p>`;
    el('summary').append(card);
  }
  const byDay = dailyUsage(rows);
  chart?.destroy();
  chart = new Chart(document.querySelector('canvas')!, {
    type: 'bar',
    data: { labels: byDay.map(([day]) => day), datasets: [
      { type: 'line', label: 'Spend (USD)', data: byDay.map(([, d]) => d.usd), borderColor: '#087356',
        backgroundColor: '#087356', yAxisID: 'spend', pointRadius: 3 },
      { type: 'bar', label: 'Analyses', data: byDay.map(([, d]) => d.count), backgroundColor: '#a3d3eb',
        borderRadius: 5, maxBarThickness: 42 },
    ] },
    options: { responsive: true, maintainAspectRatio: false, animation: false, scales: {
      y: { beginAtZero: true, ticks: { precision: 0 } },
      spend: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false },
        ticks: { callback: v => '$' + v } },
    } },
  });
  el('accounts').replaceChildren();
  const grouped = new Map<number, PhotoUsage[]>();
  for (const row of rows) {
    if (!grouped.has(row.userId)) grouped.set(row.userId, []);
    grouped.get(row.userId)!.push(row);
  }
  for (const a of accounts) {
    const data = stats(grouped.get(a.id) ?? []);
    const toggle = document.createElement('button');
    toggle.textContent = a.disabled ? 'Enable' : 'Disable';
    toggle.setAttribute('aria-label', toggle.textContent + ' photo access for ' + a.email);
    toggle.onclick = action(async () => {
      await api('access', 'PUT', { userId: a.id, disabled: !a.disabled });
      await load();
    });
    appendRow(el('accounts'), [a.email, data.count, money(data.cost), money(data.held), toggle]);
  }
  el('history').replaceChildren();
  for (const row of rows.slice(0, limit)) {
    appendRow(el('history'), historyValues(row, emails.get(row.userId)!));
  }
  el('history-count').textContent = `${Math.min(limit, rows.length)} of ${rows.length} ${rows.length === 1 ? 'request' : 'requests'}`;
  el('more').hidden = rows.length <= limit;
}

el('login').onsubmit = action(async () => {
  await api('login', 'POST', { email: field('email').value, password: field('password').value });
  field('password').value = '';
  await load();
});
el('logout').onclick = action(async () => { await api('logout', 'POST'); location.reload(); });
el('reload').onclick = action(load);
el('limits').onsubmit = action(async () => {
  el('saved').textContent = '';
  await api('limits', 'PUT', { daily: field('daily').valueAsNumber,
    monthlyCents: Math.round(field('monthly').valueAsNumber * 100), warningPercent: field('warning').valueAsNumber });
  await load();
  el('saved').textContent = 'Limits saved.';
});
el('filters').oninput = () => { limit = 50; render(); };
el('filters').onreset = () => setTimeout(() => { limit = 50; render(); }, 0);
el('more').onclick = () => { limit += 50; render(); };
el('export').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv(filtered().rows, emails)], { type: 'text/csv;charset=utf-8' }));
  a.download = 'fareloch-photo-usage.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
void action(load)();
