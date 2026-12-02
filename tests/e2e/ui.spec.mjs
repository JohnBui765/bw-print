// tests/e2e/ui.spec.mjs
//
// The interface: the report and preview, the text check, settings that are
// remembered, clear errors, Cancel, and "All as .zip".

import { test, expect } from '@playwright/test';
import { downloadedBytes, makePdf, pdfFile } from './helpers.mjs';

test('a converted file shows its report, text check and preview', async ({ page }) => {
  await page.goto('./');
  await page.setInputFiles('#file-input', pdfFile('Two pages.pdf', await makePdf({ pages: 2 })));
  const card = page.locator('.file').first();
  await expect(card).toHaveAttribute('data-status', 'done', { timeout: 45_000 });

  await card.getByRole('button', { name: 'Details' }).click();
  const summary = card.locator('.summary li');
  await expect(summary.first()).toContainText('2 pages');
  await expect(card.locator('.summary')).toContainText('Text identical on every page.');

  await expect(card.locator('.page-label')).toHaveText('Page 1 of 2', { timeout: 20_000 });
  const widths = await card.locator('canvas').evaluateAll((canvases) => canvases.map((canvas) => canvas.width));
  expect(widths).toHaveLength(2);
  expect(widths.every((width) => width > 50)).toBe(true);
  const pixels = await card.locator('canvas').evaluateAll((canvases) => canvases.map((canvas) => canvas.width * canvas.height));
  expect(Math.max(...pixels)).toBeLessThanOrEqual(2_000_000);

  await card.getByRole('button', { name: 'Next ›' }).click();
  await expect(card.locator('.page-label')).toHaveText('Page 2 of 2');
  await expect(card.getByRole('button', { name: 'Next ›' })).toBeDisabled();
  await card.getByLabel('Photocopy view').check();

  // Closing the details frees the preview.
  await card.getByRole('button', { name: 'Details' }).click();
  await expect(card.locator('canvas')).toHaveCount(0);
});

test('settings are remembered under bwprint:settings', async ({ page }) => {
  await page.goto('./');
  await page.locator('#settings > summary').click();
  await page.locator('select[name="preset"]').selectOption('greyscale');
  await page.locator('select[name="emphasis"]').selectOption('underline');
  await page.reload();
  await page.locator('#settings > summary').click();
  await expect(page.locator('select[name="preset"]')).toHaveValue('greyscale');
  await expect(page.locator('select[name="emphasis"]')).toHaveValue('underline');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('bwprint:settings')));
  expect(stored.preset).toBe('greyscale');
  const otherKeys = await page.evaluate(() => Object.keys(localStorage).filter((key) => !key.startsWith('bwprint:')));
  expect(otherKeys).toEqual([]);

  await page.getByRole('button', { name: 'Reset to defaults' }).click();
  await expect(page.locator('select[name="preset"]')).toHaveValue('photocopy');
});

test('a file that is not a PDF gets a clear message', async ({ page }) => {
  await page.goto('./');
  await page.setInputFiles('#file-input', pdfFile('notes.pdf', Buffer.from('this is not a pdf at all')));
  const card = page.locator('.file').first();
  await expect(card).toHaveAttribute('data-status', 'error', { timeout: 30_000 });
  await expect(card.locator('.file-status')).toContainText('isn’t a PDF');
  await expect(card.getByRole('button', { name: 'Convert again' })).toBeVisible();
  await card.getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.file')).toHaveCount(0);
  await expect(page.locator('#empty-state')).toBeVisible();
});

test('Cancel leaves every file finished or cancelled, never stuck', async ({ page }) => {
  await page.goto('./');
  const files = [];
  for (let number = 1; number <= 5; number += 1) files.push(pdfFile(`File ${number}.pdf`, await makePdf({ pages: 3 })));
  await page.setInputFiles('#file-input', files);
  await page.locator('#cancel-button').click();
  await expect(page.locator('#cancel-button')).toBeHidden({ timeout: 30_000 });
  const statuses = await page.locator('.file').evaluateAll((cards) => cards.map((card) => card.dataset.status));
  expect(statuses).toHaveLength(5);
  expect(statuses.every((status) => status === 'done' || status === 'cancelled')).toBe(true);
  expect(statuses).toContain('cancelled');

  // A cancelled file can be converted again with a fresh worker.
  // (Locate it by id: a status-based locator would stop matching once it restarts.)
  const id = await page.locator('.file[data-status="cancelled"]').first().getAttribute('data-id');
  const retried = page.locator(`.file[data-id="${id}"]`);
  await retried.getByRole('button', { name: 'Convert again' }).click();
  await expect(retried).toHaveAttribute('data-status', 'done', { timeout: 45_000 });
});

test('All as .zip saves every finished file in one zip', async ({ page }) => {
  await page.goto('./');
  await page.setInputFiles('#file-input', [
    pdfFile('Unit 1.pdf', await makePdf({ title: 'Unit 1' })),
    pdfFile('Unit 2.pdf', await makePdf({ title: 'Unit 2' })),
  ]);
  await expect(page.locator('.file[data-status="done"]')).toHaveCount(2, { timeout: 45_000 });
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'All as .zip' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^bw-print-\d{8}-\d{4}\.zip$/);
  const bytes = await downloadedBytes(download);
  expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
  expect(bytes.includes(Buffer.from('Unit 1_BW.pdf'))).toBe(true);
  expect(bytes.includes(Buffer.from('Unit 2_BW.pdf'))).toBe(true);
});
