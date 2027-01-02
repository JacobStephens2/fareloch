// USDA Foundation, SR Legacy and FNDDS survey foods (JSON downloads) -> one JSON line per food.
// usage: node 3-usda-generic.mjs <out.jsonl> <foundation.zip> <sr_legacy.zip> <survey.zip>
import { execFileSync } from 'node:child_process';
import { lineBatches, zipMember, JsonlWriter } from './io.mjs';

const [, , output, ...zips] = process.argv;
// Energy is reported in several ways; the first one present is used.
const ENERGY = [2048, 2047, 1008];
const SUGAR = [2000, 1063];
const FAT = [1004, 1085];
const CARBS = [1005, 1050];

function measure(p) {
  let label = p.portionDescription ?? '';
  if (!label) {
    const unit = p.measureUnit?.name && p.measureUnit.name !== 'undetermined' ? p.measureUnit.name : '';
    label = [p.amount ?? p.value ?? 1, unit, p.modifier ?? ''].filter((x) => x !== '').join(' ');
  }
  return { label: label.trim(), g: p.gramWeight };
}

const out = new JsonlWriter(output);
const counts = {};
for (const zip of zips) {
  const name = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n').find((m) => m.endsWith('.json'));
  for await (const lines of lineBatches(zipMember(zip, name))) {
    for (const line of lines) {
      const text = line.toString('utf8').trim().replace(/,$/, '');
      if (!text.startsWith('{"foodClass"')) continue;
      let f;
      try { f = JSON.parse(text); } catch { f = JSON.parse(text.replace(/\]\s*\}$/, '')); } // the last food closes the file
      const amount = new Map();
      for (const x of f.foodNutrients) if (x.amount !== undefined && x.nutrient) amount.set(x.nutrient.id, x.amount);
      const first = (ids) => { for (const id of ids) if (amount.has(id)) return amount.get(id); return null; };
      const n = {
        kcal: first(ENERGY), carbs: first(CARBS), protein: first([1003]), fat: first(FAT),
        fibre: first([1079]), sugar: first(SUGAR), alcohol: first([1018]),
      };
      counts[f.dataType] = (counts[f.dataType] ?? 0) + 1;
      await out.write({
        id: f.fdcId, type: f.dataType, name: f.description,
        cat: f.foodCategory?.description ?? f.wweiaFoodCategory?.wweiaFoodCategoryDescription ?? null, n,
        m: (f.foodPortions ?? []).filter((p) => p.gramWeight > 0).sort((a, b) => (a.sequenceNumber ?? 0) - (b.sequenceNumber ?? 0)).map(measure),
      });
    }
  }
}
await out.close();
console.log(JSON.stringify(counts));
