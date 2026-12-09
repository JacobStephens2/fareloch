import { weight } from '../api';
import type { WeightLog } from '../types';
import { createMountedLifetime } from '../mounted-lifetime';

export function mountWeightHistorySession(container: HTMLElement, {
  logs, isParentLive, onEdit, onDeleteSuccess,
}: {
  logs: readonly WeightLog[];
  isParentLive: () => boolean;
  onEdit: (reading: WeightLog, button: HTMLButtonElement) => void;
  onDeleteSuccess: () => void;
}): () => void {
  if (!container.isConnected || !isParentLive()) return () => {};
  const readings = logs.slice(0, 14).map(log => ({ ...log }));
  container.innerHTML = readings.length ? '<h3>Recent Entries</h3>'
    : '<p class="text-muted">No entries yet. Log a measurement above.</p>';
  const rows = readings.map(log => {
    const date = new Date(log.date + 'T12:00:00');
    const dateStr = date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const label = log.time ? `${dateStr} at ${log.time}` : dateStr;
    const row = document.createElement('div');
    row.className = 'weight-entry';
    row.innerHTML = `
      <span class="weight-date"></span>
      <span class="weight-value"></span>
      <button type="button" class="btn btn-weight-secondary btn-edit-weight">Edit</button>
      <button type="button" class="btn-icon btn-delete-weight">&times;</button>
    `;
    row.querySelector('.weight-date')!.textContent = label;
    const value = row.querySelector('.weight-value')!;
    if (log.weight_lbs != null) value.textContent = `${log.weight_lbs} lbs`;
    if (log.waist_inches != null) {
      if (log.weight_lbs != null) value.append(' ');
      const waist = document.createElement('span');
      waist.className = 'weight-waist';
      waist.textContent = `Waist ${log.waist_inches}"`;
      value.append(waist);
    }
    const edit = row.querySelector<HTMLButtonElement>('.btn-edit-weight')!;
    const remove = row.querySelector<HTMLButtonElement>('.btn-delete-weight')!;
    edit.setAttribute('aria-label', `Edit entry for ${label}`);
    remove.setAttribute('aria-label', `Delete entry for ${label}`);
    edit.dataset.id = remove.dataset.id = String(log.id);
    container.append(row);
    return { log, edit, remove };
  });
  const lifetime = createMountedLifetime(container, { ownedNodes: [...container.querySelectorAll('*')] });
  const isLive = () => {
    if (!isParentLive()) lifetime.dispose();
    return lifetime.isLive();
  };
  for (const { log, edit, remove } of rows) {
    const { id } = log;
    let reserved = false;
    edit.addEventListener('click', () => {
      if (isLive() && !reserved) onEdit({ ...log }, edit);
    }, { signal: lifetime.signal });
    remove.addEventListener('click', async () => {
      if (!isLive() || reserved) return;
      reserved = true;
      if (!confirm('Delete this entry?')) {
        reserved = false;
        return;
      }
      if (!isLive()) return;
      try {
        await weight.delete(id);
      } catch {
        if (isLive()) reserved = false;
        return;
      }
      // Accepted persistence and successful refresh belong to the original parent,
      // even when this rendered history has since retired or been replaced.
      onDeleteSuccess();
    }, { signal: lifetime.signal });
  }
  return lifetime.dispose;
}
