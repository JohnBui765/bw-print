// tests/e2e/offline.spec.mjs
//
// The offline promise: after one visit, the app installs its service worker,
// keeps working with the network switched off, converts a PDF and saves it.
// It also proves the same-origin rule: another app's cache (otherapp-v1)
// survives our clean-up, while an old bwprint- cache is deleted.

import { test, expect } from '@playwright/test';
import { downloadedBytes, makePdf, pdfFile } from './helpers.mjs';

test('installs, works offline, converts and saves, and spares other apps’ caches', async ({ page, context }) => {
  // Before our worker exists, plant two caches from a page in the app folder.
  await page.goto('vendor/VERSIONS.md');
  await page.evaluate(async () => {
    const other = await caches.open('otherapp-v1');
    await other.put('/otherapp/data.json', new Response('{"kept":true}'));
    await caches.open('bwprint-static-old');
  });

  // First visit: the worker installs, activates and takes control.
  await page.goto('./');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 45_000 });
  const keys = await page.evaluate(() => caches.keys());
  expect(keys).toContain('otherapp-v1');
  expect(keys).not.toContain('bwprint-static-old');
  expect(keys.filter((key) => /^bwprint-static-[0-9a-f]{12}$/.test(key))).toHaveLength(1);
  const kept = await page.evaluate(async () => (await caches.open('otherapp-v1')).match('/otherapp/data.json').then((r) => r?.text()));
  expect(kept).toBe('{"kept":true}');

  // No network from here on.
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'BW Print' })).toBeVisible();

  await page.setInputFiles('#file-input', pdfFile('Lesson one.pdf', await makePdf()));
  const card = page.locator('.file').first();
  await expect(card).toHaveAttribute('data-status', 'done', { timeout: 45_000 });
  await expect(card.locator('.file-status')).toContainText('Done');

  const downloadPromise = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Download' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('Lesson one_BW.pdf');
  const bytes = await downloadedBytes(download);
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

  // The preview (pdf.js) also works offline.
  await card.getByRole('button', { name: 'Details' }).click();
  await expect(card.locator('.page-label')).toHaveText('Page 1 of 1', { timeout: 20_000 });
  await context.setOffline(false);
});
