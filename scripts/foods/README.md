# The food database

`build.mjs` makes `foods.jsonl`, one food a line, from public sources. Plain Node 22, no packages.

    node scripts/foods/build.mjs --work <folder> --out <folder>/foods.jsonl \
      --labels <readings.jsonl> --labels <more-readings.jsonl> --exclude <codes.txt>

It needs `curl`, `unzip`, about 20 GB of disk and 4 GB of memory. Downloads go to `<folder>/src` and are kept: delete
them to refresh, or add `--from 5` to redo only the merge. The USDA file names, with their dates, are at the top of
`build.mjs`; update them when USDA publishes new ones.

- `--labels`: nutrition labels read from photos (made by `scripts/food-labels`). Optional, and may be repeated.
  Without it the build works, but nothing is marked as checked against a label.
- `--exclude`: barcodes, one a line, whose photo readings must not be used, because they are kept for scoring.
- `--no-weight`: readings (`code`, `img`, `sv`) whose serving weight is not to be believed.
- `--held-out-labels`: readings of those barcodes, merged into a second file under the same rules. That file ships, and is scored once.

## Steps
1. `1-openfoodfacts.mjs`: US products from the Open Food Facts export.
2. `1b-openfoodfacts-sources.mjs`: who entered each record, and when its photos were taken.
3. `2-usda-branded.mjs`: USDA branded foods, with older versions.
4. `3-usda-generic.mjs`, `3b-generic-names.mjs`: USDA ordinary foods, with everyday names from `staples.txt`.
5. `4-merge.mjs`: one record per barcode. `resolve.mjs` picks between sources, `label-choice.mjs` between photos,
   `label-weight.mjs` judges a photo reading and its serving weight, `plain.mjs` knows foods that need no label,
   `nutrition.mjs` holds the arithmetic checks.
6. `census.mjs`: how many US barcodes are still empty or impossible.

## A line
`n` is `[kcal, carbs, protein, fat, fibre, sugar]` per 100 `su` (`g` or `ml`). `null` means not known, never zero.
`sv` and `sl` are the serving size and its name, `src` and `id` the source record, `pop` the scans, `m` the
household measures. `ck` says how far the numbers were checked:
- `label`: calories, carbs, protein and fat were read from a photo of the label, the weight is trusted and the sums add up.
- `sources`: two independent sources agree.
- `null`: neither. That includes supplements whose label leaves out what rounds to 0: those zeros were not read.

Also, where they apply: `ref` (USDA ordinary food used for plain water, salt, spices, tea bags, eggs, sugar and a few more), `svEst` (serving size worked
out from the numbers), `dup` (same product as another line), `pol` (sugar alcohols) and `alc` (alcohol).

## Tests
    node --test scripts/foods/nutrition.test.mjs

## Licences
Open Food Facts data is under the ODbL: credit it, and share a merged database under the same terms. USDA data is in
the public domain.
