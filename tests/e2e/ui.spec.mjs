// tests/e2e/ui.spec.mjs
//
// The interface: the scanner-style screen with its three filters, page
// navigation, the Lighter/Darker slider, Save and Save all, the Details
// panel, clear errors and Cancel.

import { test, expect } from '@playwright/test';
import { downloadedBytes, makePdf, pdfFile } from './helpers.mjs';

// Finished conversions so far (the app counts them on <body>).
const conversions = (page) => page.evaluate(() => Number(document.body.dataset.conversions ?? 0));

async function waitForConversions(page, count) {
  await page.waitForFunction((wanted) => Number(document.body.dataset.conversions ?? 0) >= wanted, count, { timeout: 60_000 });
}

test('a PDF shows as B&W at once, and the filters and pages switch', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('#empty-state')).toBeVisible();
  await page.setInputFiles('#file-input', pdfFile('Two pages.pdf', await makePdf({ pages: 2 })));

  await expect(page.locator('#page-frame')).toHaveAttribute('data-drawn', 'bw', { timeout: 45_000 });
  await expect(page.locator('#page-label')).toHaveText('1 of 2');
  await expect(page.getByRole('button', { name: 'B&W', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const canvas = page.locator('#page-frame canvas');
  await expect(canvas).toHaveCount(1);
  const pixels = await canvas.evaluate((element) => element.width * element.height);
  expect(pixels).toBeGreaterThan(10_000);
  expect(pixels).toBeLessThanOrEqual(6_000_000);

  await page.getByRole('button', { name: 'Greyscale', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Greyscale', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#page-frame')).toHaveAttribute('data-drawn', 'greyscale', { timeout: 45_000 });

  await page.getByRole('button', { name: 'Original', exact: true }).click();
  await expect(page.locator('#page-frame')).toHaveAttribute('data-drawn', 'original');
  await expect(page.locator('#save-button')).toBeDisabled();

  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.locator('#page-label')).toHaveText('2 of 2');
  await expect(page.getByRole('button', { name: 'Next page' })).toBeDisabled();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#page-label')).toHaveText('1 of 2');
});

test('Save downloads the version on screen', async ({ page }) => {
  await page.goto('./');
  await page.setInputFiles('#file-input', pdfFile('Lesson.pdf', await makePdf()));
  await waitForConversions(page, 2);

  const save = page.locator('#save-button');
  await expect(save).toBeEnabled();
  let downloadPromise = page.waitForEvent('download');
  await save.click();
  let download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('Lesson_BW.pdf');
  expect((await downloadedBytes(download)).subarray(0, 5).toString('latin1')).toBe('%PDF-');

  await page.getByRole('button', { name: 'Greyscale', exact: true }).click();
  downloadPromise = page.waitForEvent('download');
  await save.click();
  download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('Lesson_Greyscale.pdf');
});

test('the Lighter/Darker slider converts again and is remembered', async ({ page }) => {
  await page.goto('./');
  await page.setInputFiles('#file-input', pdfFile('Scan.pdf', await makePdf()));
  await waitForConversions(page, 2);
  const before = await conversions(page);

  await page.locator('#darkness').fill('0.8');
  await waitForConversions(page, before + 2); // B&W and Greyscale again
  await expect(page.locator('.file').first()).toHaveAttribute('data-fresh', 'true');

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('bwprint:settings')));
  expect(stored.scanDarkness).toBe(0.8);
  const otherKeys = await page.evaluate(() => Object.keys(localStorage).filter((key) => !key.startsWith('bwprint:')));
  expect(otherKeys).toEqual([]);
  await page.reload();
  await expect(page.locator('#darkness')).toHaveValue('0.8');
});

test('Details shows the report and the remaining settings', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('#details-button')).toBeDisabled();
  await page.setInputFiles('#file-input', pdfFile('Report.pdf', await makePdf({ pages: 2 })));
  await waitForConversions(page, 2);

  await page.locator('#details-button').click();
  const dialog = page.locator('#details');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#details-title')).toHaveText('Report.pdf: B&W');
  await expect(dialog.locator('.summary')).toContainText('2 pages');
  await expect(dialog.locator('.summary')).toContainText('Text identical on every page.');

  const before = await conversions(page);
  await dialog.locator('select[name="emphasis"]').selectOption('underline');
  await waitForConversions(page, before + 1);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('bwprint:settings')));
  expect(stored.emphasis).toBe('underline');

  await dialog.getByLabel('Preview as a photocopy (pure black and white)').check();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
});

test('Save all puts every file in one zip', async ({ page }) => {
  await page.goto('./');
  await page.setInputFiles('#file-input', [
    pdfFile('Unit 1.pdf', await makePdf({ title: 'Unit 1' })),
    pdfFile('Unit 2.pdf', await makePdf({ title: 'Unit 2' })),
  ]);
  const saveAll = page.locator('#save-all-button');
  await expect(saveAll).toBeVisible();
  await expect(page.locator('.file[data-fresh="true"]')).toHaveCount(2, { timeout: 60_000 });

  const downloadPromise = page.waitForEvent('download');
  await saveAll.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^bw-print-\d{8}-\d{4}\.zip$/);
  const bytes = await downloadedBytes(download);
  expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
  expect(bytes.includes(Buffer.from('Unit 1_BW.pdf'))).toBe(true);
  expect(bytes.includes(Buffer.from('Unit 2_BW.pdf'))).toBe(true);
});

test('a file that is not a PDF gets a clear message', async ({ page }) => {
  await page.goto('./');
  await page.setInputFiles('#file-input', pdfFile('notes.pdf', Buffer.from('this is not a pdf at all')));
  const item = page.locator('.file').first();
  await expect(item).toHaveAttribute('data-status', 'error', { timeout: 30_000 });
  await expect(item.locator('.file-status')).toContainText('isn’t a PDF');
  await expect(page.locator('#problem-text')).toContainText('isn’t a PDF');
  await expect(item.getByRole('button', { name: 'Convert again' })).toBeVisible();
  await item.getByRole('button', { name: 'Remove notes.pdf' }).click();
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
  const statuses = await page.locator('.file').evaluateAll((items) => items.map((item) => item.dataset.status));
  expect(statuses).toHaveLength(5);
  expect(statuses.every((status) => status === 'done' || status === 'cancelled')).toBe(true);
  expect(statuses).toContain('cancelled');

  // A cancelled file can be converted again.
  const id = await page.locator('.file[data-status="cancelled"]').first().getAttribute('data-id');
  const retried = page.locator(`.file[data-id="${id}"]`);
  await retried.getByRole('button', { name: 'Convert again' }).click();
  await expect(retried).toHaveAttribute('data-status', 'done', { timeout: 45_000 });
});
