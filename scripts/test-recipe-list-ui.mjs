import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const names = [
  'Lemon chicken bowl',
  'Roasted sweet potato and black bean bowls with lime and avocado',
  'ChocolateAlmondOvernightOatsWithStrawberriesAndToastedCoconut',
];
const server = await createServer({ server: { host: '127.0.0.1', ws: false } });
let browser;
try {
  // Vite's listen() replaces port 0 with its default development port.
  const http = server.httpServer;
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const home = `http://127.0.0.1:${http.address().port}/`;
  browser = await chromium.launch({
    ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' }),
    headless: true,
  });

  for (const width of [320, 360]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://analytics.stephens.page/**', route => route.abort());
    await page.addInitScript(() => localStorage.setItem('guest_mode', 'true'));
    await page.goto(`${home}#/recipes`);
    await page.evaluate(async names => {
      const { recipes } = await import('/src/api.ts');
      for (const name of names) {
        await recipes.create({
          name, totalServings: 2, servingUnit: 'bowl', ingredients: [],
          manualCalories: 560, manualCarbsG: 48, manualProteinG: 36, manualFatG: 24,
        });
      }
    }, names);
    await page.reload();

    async function checkList(view, quickLog) {
      await page.getByText(names[0], { exact: true }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert(await page.evaluate(() => [document.documentElement, document.body].every(
        element => element.scrollWidth <= window.innerWidth,
      )), `${view} at ${width}px: the page must fit the viewport`);

      for (const name of names) {
        const title = page.getByText(name, { exact: true });
        const row = page.locator('.food-item').filter({ has: title });
        const label = `${view} at ${width}px (${name})`;
        const titleFitsWithinBounds = await title.evaluate(element => {
          const bounds = element.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(element);
          const fragments = [...range.getClientRects()];
          return fragments.length > 0 && fragments.every(rect =>
            rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 &&
            rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1);
        });
        assert(titleFitsWithinBounds, `${label}: full title must fit without clipping`);

        if (width === 320) {
          const titleBox = await title.boundingBox();
          const chipsBox = await row.locator('.food-item-macros').boundingBox();
          assert(chipsBox && chipsBox.y >= titleBox.y + titleBox.height,
            `${label}: nutrition chips must move below the title when space is tight`);
        }

        const rowBox = await row.boundingBox();
        for (const text of ['Manual macros · 2 bowls', '280', '24c', '18p', '12f']) {
          const box = await row.getByText(text, { exact: true }).boundingBox();
          assert(box && box.x >= rowBox.x && box.x + box.width <= rowBox.x + rowBox.width,
            `${label}: ${text} must be visible within the row`);
        }
        if (quickLog) {
          const box = await row.getByRole('button', { name: `Quick-log one serving of ${name}` }).boundingBox();
          assert(box && box.width === 44 && box.height === 44 && box.x + box.width <= width,
            `${label}: Quick Log must be a visible 44px square`);
        }
      }
      console.log(`PASS ${view} at ${width}px: full titles, serving details, and four nutrition chips fit`);
    }

    await checkList('Recipes', false);
    await page.getByText(names[2], { exact: true }).tap();
    await page.getByRole('heading', { name: 'Edit Recipe' }).waitFor();
    await page.waitForFunction(name => document.querySelector('#recipe-name').value === name, names[2]);

    await page.goto(`${home}#/log?meal=lunch`);
    await page.getByRole('button', { name: 'Recipes', exact: true }).tap();
    await checkList('Log Food Recipes', true);
    await page.getByText(names[1], { exact: true }).tap();
    await page.getByRole('heading', { name: names[1] }).waitFor();
    assert.equal(await page.getByLabel('Servings', { exact: true }).inputValue(), '1');
    const mealAdd = page.locator('#food-detail-modal');
    const title = mealAdd.getByRole('heading', { name: names[1] });
    await title.hover();
    const titleBox = await title.boundingBox();
    const x = titleBox.x + titleBox.width / 2;
    await page.mouse.move(x, titleBox.y + titleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, 10, { steps: 12 });
    await page.mouse.up();
    assert(await mealAdd.isVisible(), 'Dragging from the Meal add title onto the backdrop must leave the form open');
    await page.mouse.down();
    await page.mouse.move(x, titleBox.y + titleBox.height / 2, { steps: 12 });
    await page.mouse.up();
    assert(await mealAdd.isVisible(), 'Dragging from the backdrop into Meal add must leave the form open');
    await page.locator('#modal-close').tap();
    await page.locator('#tab-content').getByText(names[1], { exact: true }).tap();
    await mealAdd.tap({ position: { x: 10, y: 10 } });
    assert(!await mealAdd.isVisible(), 'Tapping the Meal add backdrop must close the form');

    await page.getByRole('button', { name: `Quick-log one serving of ${names[0]}` }).tap();
    await page.getByText('1 entry added', { exact: true }).waitFor();
    assert(!await page.getByLabel('Servings', { exact: true }).isVisible(), 'Quick Log must leave the meal-add form closed');
    await page.getByRole('button', { name: 'Done' }).tap();
    const loggedRecipe = page.getByText(names[0], { exact: true });
    const loggedRow = page.locator('.meal-item').filter({ has: loggedRecipe });
    // The recipe name is already visible in Log Food while the Dashboard loads.
    await loggedRow.waitFor();
    assert.equal(await loggedRow.getByText('280', { exact: true }).count(), 1, 'The dashboard must show one serving of the recipe');
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px: rows open the editor and meal-add form, and Quick Log adds one serving`);
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
