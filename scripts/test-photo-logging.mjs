import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import sharp from 'sharp';

const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, optimizeDeps: { include: ['chart.js/auto'] } });
const errors = [];
let browser;
try {
  await server.listen();
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  const origin = server.resolvedUrls.local[0];
  const user = { id: 7, emailVerified: true, email: 'person@example.org', targetCalories: 2400,
    targetCarbsG: 230, targetProteinG: 150, targetFatG: 75 };
  const item = { name: 'Rice', quantity: 1, unit: 'cup', calories: 205, carbsG: 45, fatG: 0.5, proteinG: 4 };
  const buffer = await sharp({ create: { width: 2000, height: 1200, channels: 3, background: '#469076' } })
    .withMetadata().jpeg().toBuffer();
  const photo = { name: 'meal.jpg', mimeType: 'image/jpeg', buffer };
  const meals = [], analyses = [], confirmations = [], verifications = [];
  let signedOut = true;
  let verified = false, signedIn = false, limit = 10;
  const time = new Date().toISOString();
  await page.route('**/*', async route => {
    const req = route.request();
    if (!req.url().startsWith(origin)) return route.abort();
    const path = new URL(req.url()).pathname;
    if (!path.startsWith('/api/')) return route.continue();
    const respond = (json, status = 200) => route.fulfill({ json, status });
    switch (path.slice(5)) {
      case 'auth/me': return signedOut ? respond({ error: 'Sign in' }, 401) : respond({ user });
      case 'auth/verify-email':
        verifications.push(req.postDataJSON());
        return respond({ success: true });
      case 'photos/access': return respond({ verified, remaining: 10, reset: time,
        blocked: verified ? undefined : 'Verify your email to analyze a photo.' });
      case 'photos/analyze': {
        analyses.push(req.postDataJSON());
        return respond({ items: analyses.length === 1 ? [] : [item, { ...item, name: 'Beans' }] });
      }
      case 'photos/confirm': {
        const body = req.postDataJSON();
        confirmations.push(body);
        if (confirmations.length === 1) return route.abort();
        body.items.forEach(food => meals.push({ ...food, note: food.name, meal_type: body.mealType, servings: 1,
          id: meals.length + 1, carbs_g: food.carbsG, fat_g: food.fatG, protein_g: food.proteinG }));
        return respond({ count: body.items.length });
      }
      case 'photo-admin/login': signedIn = true; return respond({});
      case 'photo-admin/limits': limit = req.postDataJSON().daily; return respond({});
      case 'photo-admin/report': return signedIn ? respond({
        adminId: 7, now: time, accounts: [{ id: 7, email: user.email, disabled: false }],
        limits: { daily: limit, warningPercent: 80, monthlyCents: 1000 },
        usage: [{ time, model: 'gpt-5.4-mini', userId: 7, input: 2000, cached: 1000, output: 200,
          costMicros: 1725, reservedMicros: 15360, outcome: 'estimated' }],
      }) : respond({ error: 'Sign in' }, 401);
      default: return respond({ meals, foods: [], recipes: [], isWorkoutDay: false, checks: [] });
    }
  });
  const at = s => page.locator(s);
  // Verification links often open in a different browser from the signed-in app.
  await page.goto(origin + '#/verify-email?token=verification-fixture');
  await page.locator('#login-form, #verify-msg .form-success').first().waitFor();
  assert.deepEqual(verifications, [{ token: 'verification-fixture' }]);
  await page.getByText('Go to dashboard').click();
  await at('#login-form').waitFor();
  signedOut = false;
  await page.goto('about:blank');
  await page.goto(origin);
  await at('#date-prev').click();
  await page.getByLabel('Log Lunch from photo').click();
  await page.getByText('Verify your email to analyze a photo.').waitFor();
  verified = true;
  await at('#check-access').click();
  await at('#photo-take').waitFor();
  assert.equal(await at('#photo-camera').getAttribute('capture'), 'environment');
  await at('#photo-file').setInputFiles(photo);
  await at('#photo-context textarea').fill('Half a plate');
  assert.equal(analyses.length, 0);
  await at('#analyze').click();
  await page.getByText(/No food recognized/).waitFor();
  const meta = await sharp(Buffer.from(analyses[0].image.split(',')[1], 'base64')).metadata();
  assert.equal(meta.width, 1024);
  assert.equal(meta.exif, undefined);
  await at('#photo-context textarea').fill('Rice and beans');
  await at('#analyze').click();
  await at('.photo-item').nth(1).waitFor();
  assert.notEqual(analyses[0].requestId, analyses[1].requestId);
  assert.equal(analyses[1].context, 'Rice and beans');
  await at('[data-key=quantity]').first().fill('0.5');
  assert.equal(await at('[data-key=calories]').first().inputValue(), '102.5');
  await at('#photo-add').click();
  await at('[data-key=name]').last().fill('Olive oil');
  await at('[data-key=calories]').last().fill('120');
  await page.getByLabel('Remove food').nth(1).click();
  assert.match(await at('.photo-log output').innerText(), /223 kcal/);
  for (const field of await at('[data-key=fatG]').all()) await field.fill('0.04');
  assert.match(await at('.photo-log output').innerText(), /0g fat/);
  await at('#photo-add').click();
  await at('.photo-item').last().evaluate(row => {
    const parent = row.parentElement;
    row.remove();
    parent.append(row);
  });
  assert.equal(await at('.photo-item').count(), 2);
  assert.equal(confirmations.length, 0);
  assert(await at('dialog').evaluate(d => d.scrollWidth <= d.clientWidth));
  await at('#photo-save').click();
  await page.getByText('Retry adding to Lunch').click();
  await at('.meal-item').nth(1).waitFor();
  assert.deepEqual(confirmations[0], confirmations[1]);
  assert.equal(confirmations[1].mealType, 'lunch');
  assert.equal(confirmations[1].date, await at('.btn-add-meal').first().getAttribute('data-date'));
  assert(!('image' in confirmations[1]));
  assert.equal(await at('dialog').count(), 0);
  await at('.btn-add-meal').last().click();
  await at('.log-page .photo-button').click();
  await at('#photo-take').waitFor();
  await at('#photo-camera').setInputFiles(photo);
  await at('#analyze').click();
  await at('.photo-item').nth(1).waitFor();
  await at('#photo-save').click();
  await page.getByText('2 entries added').waitFor();
  await at('.log-page .photo-button').click();
  await at('#photo-file').evaluate(input => {
    const parent = input.parentElement;
    input.remove();
    parent.append(input);
  });
  assert.equal(await at('dialog').count(), 0);
  await at('.log-page .photo-button').evaluate(button => {
    const parent = button.parentElement;
    button.remove();
    parent.append(button);
    button.click();
  });
  assert.equal(await at('dialog').count(), 0);
  assert.equal(confirmations.length, 3);

  await page.goto(origin + 'src/admin/index.html');
  await at('#email').fill(user.email);
  await at('#password').fill('test-only');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await at('#history tr').waitFor();
  assert.match(await at('#budget').innerText(), /0.001725/);
  await at('#exclude').check();
  assert.equal(await at('#history tr').count(), 0);
  await at('summary').click();
  await at('#daily').fill('4');
  await page.getByText('Save limits').click();
  await page.getByText('Limits saved.').waitFor();
  assert.equal(limit, 4);
  assert.deepEqual(errors, []);
  console.log('PASS photo review, retries, Dashboard and Log Food updates, and admin usage controls');
} catch (error) {
  console.error(errors);
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
