import { caloriesFromMacros, type Macros } from '../../server/src/nutrition';
import { createMountedLifetime } from '../mounted-lifetime';

// 'label' is a Custom Food form copied from a label: a blank there is a number the label does not give.
type FormKind = 'quick' | 'custom' | 'label' | 'manual';
type NullableMacros = { [Field in keyof Macros]: number | null };
type MacrosEntry<Values> = {
  read(): Values | undefined;
  hydrate(values: NullableMacros): void;
  dispose(): void;
};

export function mountMacrosEntry(host: HTMLElement, kind: 'manual' | 'label', onChange?: () => void, isParentLive?: () => boolean): MacrosEntry<NullableMacros>;
export function mountMacrosEntry(host: HTMLElement, kind: 'quick' | 'custom', onChange?: () => void, isParentLive?: () => boolean): MacrosEntry<Macros>;
export function mountMacrosEntry(host: HTMLElement, kind: FormKind, onChange?: () => void, isParentLive?: () => boolean): MacrosEntry<NullableMacros>;
// Controls, parsing and sticky calorie overrides belong to this mounted entry, not its parent's writes.
export function mountMacrosEntry(host: HTMLElement, kind: FormKind, onChange?: () => void, isParentLive = () => true): MacrosEntry<NullableMacros> {
  const prefix = { quick: 'quick', custom: 'cf', label: 'cf', manual: 'manual' }[kind];
  host.innerHTML = `
    <div class="form-row">
      ${[['carbs', 'Carbs'], ['protein', 'Protein'], ['fat', 'Fat']].map(([name, label]) => `
        <div class="form-group">
          <label for="${prefix}-${name}">${label} (g)</label>
          <input type="number" id="${prefix}-${name}" min="0" step="0.1" />
        </div>
      `).join('')}
    </div>
    <div class="form-group">
      <label for="${prefix}-cal">Calories <span class="form-hint" id="${prefix}-cal-hint">(auto-calculated)</span></label>
      <input type="number" id="${prefix}-cal" min="0" step="1" />
    </div>
  `;
  const field = (name: string) => host.querySelector<HTMLInputElement>(`#${prefix}-${name}`)!;
  const fields = { calories: field('cal'), carbsG: field('carbs'), proteinG: field('protein'), fatG: field('fat') };
  const controls = Object.values(fields);
  let overridden = false;
  const { isLive: isMounted, signal, dispose } = createMountedLifetime(host, { ownedNodes: controls });
  const isLive = () => isMounted() && isParentLive();
  function parse(raw: string): number | null {
    if (kind === 'quick' || kind === 'custom') return parseFloat(raw) || 0;
    if (raw.trim() === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }
  for (const control of controls) {
    control.addEventListener('input', () => {
      if (!isLive()) return;
      if (control === fields.calories) overridden = true;
      else if (!overridden) {
        // Calories worked out from half a label would be too low, and would look like the label's own.
        const partial = kind === 'label' && [fields.carbsG, fields.proteinG, fields.fatG].some(grams => grams.value.trim() === '');
        fields.calories.value = partial ? '' : String(caloriesFromMacros(
          parseFloat(fields.carbsG.value) || 0,
          parseFloat(fields.proteinG.value) || 0,
          parseFloat(fields.fatG.value) || 0,
        ));
      }
      onChange?.();
    }, { signal });
  }
  return {
    read() {
      if (!isLive()) return;
      return { calories: parse(fields.calories.value), carbsG: parse(fields.carbsG.value), proteinG: parse(fields.proteinG.value), fatG: parse(fields.fatG.value) };
    },
    hydrate(values) {
      if (!isLive()) return;
      for (const key of Object.keys(fields) as (keyof Macros)[]) fields[key].value = values[key] == null ? '' : String(values[key]);
    },
    dispose,
  };
}
