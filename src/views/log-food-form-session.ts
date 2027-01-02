import { foods, meals } from '../api';
import { createMountedLifetime } from '../mounted-lifetime';
import type { Food, MealType, UnknownProduct } from '../types';
import type { Macros } from '../../server/src/nutrition';
import { mountMacrosEntry } from './macros-entry';

type FormOptions = {
  isParentLive: () => boolean;
} & (
  | {
      kind: 'quick';
      mealType: MealType;
      date: string;
      quickLog: (data: Parameters<typeof meals.quickLog>[0]) => Promise<unknown>;
      onSaved: () => void;
    }
  // Without a Meal type the food is for a recipe. A product arrives when nobody knows its nutrition.
  | { kind: 'custom'; mealType?: MealType; product?: UnknownProduct; onCreated: (food: Food) => void; onCancel: () => void }
);

// Local controls retire together; accepted persistence keeps its original Log Food owner.
export function mountLogFoodFormSession(host: HTMLElement, options: FormOptions): () => void {
  if (!host.isConnected || !options.isParentLive()) return () => {};
  const quick = options.kind === 'quick';
  const prefix = quick ? 'quick' : 'cf';
  const addTo = options.mealType ? ` to ${options.mealType.charAt(0).toUpperCase()}${options.mealType.slice(1)}` : ' Ingredient';
  const product = options.kind === 'custom' ? options.product : undefined;
  host.innerHTML = `
    ${product ? '<p class="label-notice" role="status">We found the product but not its nutrition. Enter it from the label, and leave blank what the label does not say.</p>' : ''}
    <form id="${quick ? 'quick-form' : 'create-food-form'}"${quick ? ' class="quick-form"' : ''}>
      <div class="form-group">
        <label for="${prefix}-name">${quick ? 'Description (optional)' : 'Name *'}</label>
        <input type="text" id="${prefix}-name" ${quick ? 'placeholder="e.g. Handful of almonds"' : 'required'} />
      </div>
      ${quick ? '' : `
        <div class="form-group">
          <label for="cf-brand">Brand</label>
          <input type="text" id="cf-brand" />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label for="cf-serving">Serving Size</label>
            <input type="number" id="cf-serving" value="1" min="0" step="0.1" />
          </div>
          <div class="form-group">
            <label for="cf-unit">Unit</label>
            <input type="text" id="cf-unit" value="serving" />
          </div>
        </div>
      `}
      <div id="${prefix}-macros"></div>
      <button type="submit" class="btn btn-primary btn-block">${quick ? 'Add' : 'Create & Add'}${addTo}</button>
      ${quick ? '' : '<button type="button" id="cancel-create" class="btn btn-outline btn-block">Cancel</button>'}
    </form>
  `;
  const form = host.querySelector<HTMLFormElement>('form')!;
  const field = (id: string) => form.querySelector<HTMLInputElement>(`#${id}`)!;
  const name = field(`${prefix}-name`);
  const brand = field('cf-brand');
  const serving = field('cf-serving');
  const unit = field('cf-unit');
  if (product) {
    name.value = product.name;
    brand.value = product.brand ?? '';
    if (product.servingSize && product.servingUnit) {
      serving.value = String(product.servingSize);
      unit.value = product.servingUnit;
    }
  }
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const cancel = form.querySelector<HTMLButtonElement>('#cancel-create');
  const macrosHost = form.querySelector<HTMLElement>(`#${prefix}-macros`)!;
  let lifetime: ReturnType<typeof createMountedLifetime> | undefined;
  const entry = mountMacrosEntry(macrosHost, product ? 'label' : options.kind, undefined, isLive);
  // A label always states its calories. Leaving them out would log the 0 kcal this form is here to avoid.
  if (product) field('cf-cal').required = true;
  lifetime = createMountedLifetime(host, {
    ownedNodes: [form, ...form.querySelectorAll('input, button, [id]')],
    cleanup: () => entry.dispose(),
  });
  function isLive(): boolean {
    if (!lifetime?.isLive()) return false;
    if (options.isParentLive()) return true;
    lifetime.dispose();
    return false;
  }
  if (!isLive()) return lifetime.dispose;
  let submission: 'idle' | 'pending' | 'succeeded' = 'idle';

  cancel?.addEventListener('click', () => {
    if (!isLive() || options.kind !== 'custom') return;
    lifetime!.dispose();
    options.onCancel();
  }, { signal: lifetime.signal });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!isLive() || submission !== 'idle') return;
    const values = entry.read();
    if (!values) return;
    if (product && values.calories === null) {
      field('cf-cal').reportValidity();
      return;
    }
    submission = 'pending';
    submit.disabled = true;
    let created: Food | undefined;
    try {
      if (options.kind === 'quick') {
        await options.quickLog({ date: options.date, mealType: options.mealType, name: name.value || undefined, ...values as Macros });
      } else {
        const result = await foods.create({
          name: name.value,
          brand: brand.value || null,
          ...(product?.barcode ? { barcode: product.barcode } : {}),
          serving_size: parseFloat(serving.value) || 1,
          serving_unit: unit.value || 'serving',
          calories: values.calories,
          carbs_g: values.carbsG,
          protein_g: values.proteinG,
          fat_g: values.fatG,
        });
        created = result.food;
      }
    } catch {
      if (!isLive()) return;
      submission = 'idle';
      submit.disabled = false;
      submit.textContent = 'Failed - Retry';
      return;
    }
    submission = 'succeeded';
    if (options.kind === 'quick') {
      if (!isLive()) return;
      lifetime!.dispose();
      options.onSaved();
    } else options.onCreated(created!);
  }, { signal: lifetime.signal });
  return lifetime.dispose;
}
