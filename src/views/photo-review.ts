import { roundMacros, scaleMacros, storedMealTotal } from '../../server/src/nutrition';
import { createMountedLifetime } from '../mounted-lifetime';
import { macroFields, maxItems, type PhotoItem } from '../../server/src/photo-contract';

const labels = { calories: 'kcal', carbsG: 'Carbs (g)', proteinG: 'Protein (g)', fatG: 'Fat (g)' };

export function photoReview(host: HTMLElement, total: HTMLElement, add: HTMLButtonElement, save: HTMLButtonElement) {
  const rows = new Map<HTMLElement, { read: () => PhotoItem; isLive: () => boolean; dispose: () => void }>();
  const items = () => Array.from(rows.values()).filter(row => row.isLive()).map(row => row.read());

  function update() {
    const m = roundMacros(storedMealTotal(items()), 'display');
    total.textContent = `${m.calories} kcal · ${m.carbsG}g carbs · ${m.proteinG}g protein · ${m.fatG}g fat`;
    add.disabled = rows.size >= maxItems;
    save.disabled = !rows.size;
  }

  function append(item: PhotoItem) {
    if (rows.size >= maxItems) return;
    const row = document.createElement('div');
    row.className = 'photo-item';
    row.innerHTML = `
      <div class="photo-name">
        <input required aria-label="Food" maxlength="100" placeholder="Food name" data-key="name">
        <button type="button" aria-label="Remove food" class="btn-icon">&times;</button>
      </div>
      <div class="photo-portion">
        <label>Amount<input type="number" inputmode="decimal" required min="0.01" max="10000" step="any" data-key="quantity"></label>
        <label>Unit<input required maxlength="30" data-key="unit"></label>
      </div>
      <div class="photo-nutrients">
        ${macroFields.map(key => `<label>${labels[key]}<input type="number" required min="0" max="50000" step="any" inputmode="decimal" data-key="${key}"></label>`).join('')}
      </div>`;
    const input = (key: keyof PhotoItem) => row.querySelector<HTMLInputElement>(`[data-key="${key}"]`)!;
    const fields = ['name', 'quantity', 'unit', ...macroFields] as const;
    for (const key of fields) input(key).value = String(item[key]);
    function read() {
      return {
        name: input('name').value.trim(), unit: input('unit').value.trim(), quantity: input('quantity').valueAsNumber,
        calories: input('calories').valueAsNumber, carbsG: input('carbsG').valueAsNumber,
        proteinG: input('proteinG').valueAsNumber, fatG: input('fatG').valueAsNumber,
      };
    }
    // Scale from the last manual edit, so typing 1 then 18 then 180 never compounds rounding.
    let basis = { ...item };
    host.append(row);
    const lifetime = createMountedLifetime(row, {
      ownedNodes: [...row.querySelectorAll('input, button')],
      cleanup() {
        rows.delete(row);
        row.remove();
        if (host.isConnected) update();
      },
    });
    if (!lifetime.isLive()) return;
    row.addEventListener('input', event => {
      if (!lifetime.isLive()) return;
      const quantity = input('quantity').valueAsNumber;
      if (quantity > 0 && event.target === input('quantity')) {
        const scaled = roundMacros(scaleMacros(basis, quantity / basis.quantity), 'stored');
        for (const key of macroFields) input(key).value = String(scaled[key]);
      } else if (quantity > 0 && macroFields.some(key => event.target === input(key))) {
        basis = read();
      }
      update();
    }, { signal: lifetime.signal });
    row.querySelector('button')!.addEventListener('click', lifetime.dispose, { signal: lifetime.signal });
    rows.set(row, { read, ...lifetime });
    update();
    return input('name');
  }

  add.onclick = () => append({ name: '', quantity: 1, unit: 'serving', calories: 0, carbsG: 0, proteinG: 0, fatG: 0 })?.focus();
  return {
    items,
    replace(next: PhotoItem[]) {
      for (const row of rows.values()) row.dispose();
      host.replaceChildren();
      next.forEach(append);
      update();
    },
  };
}
