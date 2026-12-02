// tools/make-icons.mjs
//
// Draws the app icons from icons/icon.svg with Playwright's Chromium and saves
// them as PNG files. iPhones need a PNG "apple-touch-icon" (they ignore SVG
// icons), and Android/desktop installs read the PNGs listed in the manifest.
// The "maskable" icon shrinks the artwork into the middle 80%, so phones that
// crop icons into circles or squircles never cut it off.
//
// Run once after changing icon.svg: node tools/make-icons.mjs (commit the PNGs).

import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const icons = fileURLToPath(new URL('../icons/', import.meta.url));
const svg = readFileSync(`${icons}icon.svg`, 'utf8');

const outputs = [
  { file: 'apple-touch-icon.png', size: 180, scale: 1 },
  { file: 'icon-192.png', size: 192, scale: 1 },
  { file: 'icon-512.png', size: 512, scale: 1 },
  { file: 'icon-maskable-512.png', size: 512, scale: 0.78 },
];

// A page that shows the SVG at `size` pixels, shrunk by `scale` on a full-bleed
// background (the icon's own background colour) so nothing is transparent.
function pageFor(size, scale) {
  const inner = Math.round(size * scale);
  return `<!doctype html><html><body style="margin:0;background:#1f2a37">
    <div style="width:${size}px;height:${size}px;display:grid;place-items:center">
      <div style="width:${inner}px;height:${inner}px">${svg.replace('<svg ', `<svg width="${inner}" height="${inner}" `)}</div>
    </div></body></html>`;
}

const browser = await chromium.launch();
try {
  for (const { file, size, scale } of outputs) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(pageFor(size, scale));
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: size, height: size } });
    writeFileSync(`${icons}${file}`, png);
    await page.close();
    console.log(`icons/${file} (${size}×${size})`);
  }
} finally {
  await browser.close();
}
