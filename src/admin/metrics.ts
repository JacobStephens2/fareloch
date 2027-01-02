import type { PhotoReport, PhotoUsage } from '../../server/src/photo-contract';

export const money = (micros: number) => (micros / 1e6).toLocaleString('en-US',
  { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 });

export function stats(rows: PhotoUsage[]) {
  let cost = 0;
  let held = 0;
  let known = 0;
  const users = new Set<number>();
  for (const row of rows) {
    users.add(row.userId);
    if (row.costMicros === null) held += row.reservedMicros;
    else { cost += row.costMicros; known++; }
  }
  return { count: rows.length, users: users.size, cost, held, average: known ? money(cost / known) : '—' };
}

export function selectUsage(report: PhotoReport, account: string, exclude: boolean, from: string, to: string) {
  const accounts = report.accounts.filter(a => (!account || String(a.id) === account) && !(exclude && a.id === report.adminId));
  const ids = new Set(accounts.map(a => a.id));
  const rows = report.usage.filter(r => ids.has(r.userId) && (!from || r.time >= from) && (!to || r.time.slice(0, 10) <= to));
  return { accounts, rows };
}

export function dailyUsage(rows: PhotoUsage[]) {
  const days = new Map<string, { count: number; usd: number }>();
  for (const r of rows) {
    const day = r.time.slice(0, 10);
    const totals = days.get(day) ?? { count: 0, usd: 0 };
    totals.count++;
    totals.usd += (r.costMicros ?? 0) / 1e6;
    days.set(day, totals);
  }
  return [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function historyValues(row: PhotoUsage, email: string) {
  return [row.time, email, row.model, row.input, row.cached, row.output,
    row.costMicros === null ? null : (row.costMicros / 1e6).toFixed(6),
    row.costMicros === null ? (row.reservedMicros / 1e6).toFixed(6) : null, row.outcome];
}

export function csv(rows: PhotoUsage[], emails: Map<number, string>) {
  const header = 'Time UTC,Account,Model,Input tokens,Cached tokens,Output tokens,Estimated USD,Reserved USD,Outcome';
  return [header, ...rows.map(row => historyValues(row, emails.get(row.userId) ?? '').map(value => {
    const text = String(value ?? '');
    return '"' + (/^\s*[=+@-]/.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"';
  }).join(','))].join('\r\n');
}
