// tests/e2e/update.spec.mjs
//
// The update flow, end to end. The test serves a temporary copy of the site
// (with GitHub Pages' 10-minute Cache-Control), opens it, then "publishes" a
// new version by changing a file in the copy and regenerating its precache
// list. It checks that:
//   - the first install neither reloads the page nor shows the banner;
//   - the new version waits and shows "Update ready, tap to reload";
//   - nothing reloads until the tap; after it, the page reloads once and only
//     the new bwprint- cache is left.

import { test, expect } from '@playwright/test';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { ROOT, writePrecache } from '../../tools/precache.mjs';

const SITE = ['index.html', 'manifest.webmanifest', 'sw.js', 'precache-manifest.js', 'css', 'js', 'vendor', 'icons'];
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.json': 'application/json',
};

function copySite() {
  const dir = mkdtempSync(join(tmpdir(), 'bwprint-update-'));
  for (const item of SITE) cpSync(join(ROOT, item), join(dir, item), { recursive: true });
  return { dir, hash: writePrecache(dir).hash };
}

// A minimal static server for the copy, on a free port.
function serve(dir) {
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (!path.startsWith('/bw-print/')) return response.writeHead(404).end();
    let file = normalize(join(dir, decodeURIComponent(path.slice('/bw-print/'.length))));
    if (!file.startsWith(dir)) return response.writeHead(403).end();
    try {
      if (statSync(file).isDirectory()) file = join(file, 'index.html');
      const body = readFileSync(file);
      response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'max-age=600' });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  return new Promise((resolve) => {
    server.listen(0, 'localhost', () => resolve({ url: `http://localhost:${server.address().port}/bw-print/`, close: () => server.close() }));
  });
}

test('a new version waits for a tap, then reloads once', async ({ browser }) => {
  const site = copySite();
  const server = await serve(site.dir);
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(server.url);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 45_000 });
    await page.evaluate(() => { window.firstLoad = true; });
    await page.waitForTimeout(500); // a reload after the first install would happen here
    expect(await page.evaluate(() => window.firstLoad)).toBe(true);
    await expect(page.locator('#update-banner')).toBeHidden();

    // Publish a new version in the copy.
    appendFileSync(join(site.dir, 'css', 'app.css'), '\n/* version 2 */\n');
    const newHash = writePrecache(site.dir).hash;
    expect(newHash).not.toBe(site.hash);
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());

    const button = page.getByRole('button', { name: 'Update ready, tap to reload' });
    await expect(button).toBeVisible({ timeout: 45_000 });
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.firstLoad)).toBe(true); // still no reload

    await button.click();
    await page.waitForFunction(() => window.firstLoad === undefined, null, { timeout: 30_000 });
    await expect(page.locator('#update-banner')).toBeHidden();
    const keys = await page.evaluate(() => caches.keys());
    expect(keys.filter((key) => key.startsWith('bwprint-'))).toEqual([`bwprint-static-${newHash}`]);
  } finally {
    await context.close();
    server.close();
    rmSync(site.dir, { recursive: true, force: true });
  }
});
