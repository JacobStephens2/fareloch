import { roundMacros, scaleMacros } from '../../server/src/nutrition';
import { macroFields, maxItems, type PhotoItem } from '../../server/src/photo-contract';

const labels = { calories: 'kcal', carbsG: 'Carbs (g)', proteinG: 'Protein (g)', fatG: 'Fat (g)' };

export function photoReview(host: HTMLElement, total: HTMLElement, add: HTMLButtonElement, save: HTMLButtonElement) {
  const rows = new Map<HTMLElement, () => PhotoItem>();
  const items = () => Array.from(rows.values(), read => read());

  function update() {
    const sum = { calories: 0, carbsG: 0, proteinG: 0, fatG: 0 };
    for (const item of items()) {
      for (const key of macroFields) sum[key] += item[key] || 0;
    }
    const m = roundMacros(sum, 'display');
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
    row.addEventListener('input', event => {
      const quantity = input('quantity').valueAsNumber;
      if (quantity > 0 && event.target === input('quantity')) {
        const scaled = roundMacros(scaleMacros(basis, quantity / basis.quantity), 'stored');
        for (const key of macroFields) input(key).value = String(scaled[key]);
      } else if (quantity > 0 && macroFields.some(key => event.target === input(key))) {
        basis = read();
      }
      update();
    });
    row.querySelector('button')!.onclick = () => { rows.delete(row); row.remove(); update(); };
    rows.set(row, read);
    host.append(row);
    update();
    return input('name');
  }

  add.onclick = () => append({ name: '', quantity: 1, unit: 'serving', calories: 0, carbsG: 0, proteinG: 0, fatG: 0 })?.focus();
  return {
    items,
    replace(next: PhotoItem[]) {
      rows.clear();
      host.replaceChildren();
      next.forEach(append);
      update();
    },
  };
}
