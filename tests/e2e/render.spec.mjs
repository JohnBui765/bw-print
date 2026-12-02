// Render tests (M1 and M2): pdf.js draws PDFs in the browser and we compare pixels.
//   1. A no-op round trip (tokenize -> interpret -> serialize) renders identically.
//   2. Every converted fixture renders with grey pixels only.
// The engine runs here in Node; the browser only renders.

import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { convert, roundTrip } from '../../js/engine/index.js';

const folder = new URL('../../fixtures/generated/', import.meta.url);
const fixtures = readdirSync(folder).filter((file) => file.endsWith('.pdf')).sort();

// Renders every page of a PDF (base64) at the given scale; returns raw RGBA pixels per page.
async function renderPages(page, base64, scale = 1.5) {
  return page.evaluate(async ({ data, scale: renderScale }) => {
    const base = new URL('/bw-print/', location.href);
    const pdfjs = await import(new URL('vendor/pdfjs/pdf.min.mjs', base).href);
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.mjs', base).href;
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    const task = pdfjs.getDocument({
      data: bytes,
      cMapUrl: new URL('vendor/pdfjs/cmaps/', base).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('vendor/pdfjs/standard_fonts/', base).href,
      wasmUrl: new URL('vendor/pdfjs/wasm/', base).href,
    });
    const pdf = await task.promise;
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const pdfPage = await pdf.getPage(number);
      const viewport = pdfPage.getViewport({ scale: renderScale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      await pdfPage.render({ canvasContext: context, viewport }).promise;
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let binary = '';
      for (let index = 0; index < pixels.length; index += 32768) {
        binary += String.fromCharCode.apply(null, pixels.subarray(index, index + 32768));
      }
      pages.push({ width: canvas.width, height: canvas.height, pixels: btoa(binary) });
    }
    await task.destroy();
    return pages;
  }, { data: base64, scale });
}

const decode = (page) => Buffer.from(page.pixels, 'base64');
const base64 = (bytes) => Buffer.from(bytes).toString('base64');

test.describe('render', () => {
  test.beforeEach(async ({ page }) => {
    // A plain file in the app folder: no app, no service worker, just the right origin.
    await page.goto('vendor/VERSIONS.md');
  });

  for (const file of fixtures) {
    test(`round trip renders identically: ${file}`, async ({ page }) => {
      const input = new Uint8Array(readFileSync(new URL(file, folder)));
      const output = await roundTrip(input);
      const before = await renderPages(page, base64(input));
      const after = await renderPages(page, base64(output));
      expect(after.length).toBe(before.length);
      before.forEach((rendered, index) => {
        expect(after[index].width).toBe(rendered.width);
        const a = decode(rendered);
        const b = decode(after[index]);
        let different = 0;
        for (let offset = 0; offset < a.length; offset += 1) if (a[offset] !== b[offset]) different += 1;
        expect(different, `page ${index + 1} of ${file}`).toBe(0);
      });
    });

    test(`converted output is grey only: ${file}`, async ({ page }) => {
      const input = new Uint8Array(readFileSync(new URL(file, folder)));
      const { bytes } = await convert(input, { preset: 'photocopy' });
      const rendered = await renderPages(page, base64(bytes), 1);
      rendered.forEach((pageRender, index) => {
        const pixels = decode(pageRender);
        let coloured = 0;
        for (let offset = 0; offset < pixels.length; offset += 4) {
          const red = pixels[offset];
          const green = pixels[offset + 1];
          const blue = pixels[offset + 2];
          if (Math.max(red, green, blue) - Math.min(red, green, blue) > 6) coloured += 1;
        }
        expect(coloured, `coloured pixels on page ${index + 1} of ${file}`).toBe(0);
      });
    });
  }
});
