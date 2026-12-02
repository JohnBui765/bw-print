// tests/e2e/helpers.mjs
//
// Shared helpers for the browser tests: a small colourful PDF made on the fly
// with pdf-lib, and a way to read back a download.

import { readFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

// A one- or two-page PDF with coloured text and a tinted box.
export async function makePdf({ title = 'Present simple', pages = 1 } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= pages; number += 1) {
    const page = doc.addPage([595, 842]);
    page.drawRectangle({ x: 40, y: 700, width: 515, height: 90, color: rgb(0.85, 0.93, 1) });
    page.drawText(`${title}, page ${number}`, { x: 56, y: 740, size: 24, font, color: rgb(0.8, 0.1, 0.2) });
    page.drawText('She walks to school every day.', { x: 56, y: 640, size: 14, font, color: rgb(0.1, 0.1, 0.1) });
  }
  return Buffer.from(await doc.save());
}

export function pdfFile(name, buffer) {
  return { name, mimeType: 'application/pdf', buffer };
}

export async function downloadedBytes(download) {
  return readFileSync(await download.path());
}
