import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', ws: false } });
let browser;
try {
  // Vite's listen() treats port 0 as a request to use its default dev port.
  const http = server.httpServer;
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  browser = await chromium.launch({
    ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' }),
    headless: true,
  });
  const page = await browser.newPage({ colorScheme: 'light' });
  await page.route(/^https:\/\//, route => route.fulfill({ status: 200, body: '' }));
  await page.addInitScript(() => {
    localStorage.setItem('guest_mode', 'true');
    localStorage.setItem('guest_weight', JSON.stringify([
      { id: 7, date: '2026-11-04', time: '07:30', weight_lbs: 165, waist_inches: null, notes: null },
    ]));
  });
  await page.goto(`http://127.0.0.1:${http.address().port}/#/weight`);
  const edit = page.getByRole('button', { name: /^Edit entry/ });
  await edit.click();
  for (const button of [edit, page.getByRole('button', { name: 'Cancel', exact: true })]) {
    const border = await button.evaluate(element => {
      const styles = getComputedStyle(element);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      context.fillStyle = styles.borderTopColor;
      context.fillRect(0, 0, 1, 1);
      return { style: styles.borderTopStyle, alpha: context.getImageData(0, 0, 1, 1).data[3] };
    });
    assert.deepEqual(border, { style: 'dashed', alpha: 38 });
  }
  console.log('PASS: Weight Edit and Cancel use the dashed ghost border');
} finally {
  await browser?.close();
  await server.close();
}
