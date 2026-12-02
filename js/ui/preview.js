// js/ui/preview.js
//
// Shows one page at a time: the original on the left, the black-and-white
// version on the right, drawn by pdf.js into two canvases. Only the visible
// page is drawn, and canvases stay small (at most 2 megapixels, far below the
// iPhone's 16-megapixel limit). "Photocopy view" turns the black-and-white
// page into pure black and white, roughly what survives a photocopier.
// Tap a page to see it full width. close() frees all the memory.

import { el } from './dom.js';
import { openDocument } from './pdfjs.js';

const MAX_PIXELS = 2_000_000;

export class Preview {
  #tasks = []; // pdf.js loading tasks, one per document
  #documents = []; // [original, black-and-white]
  #renders = []; // pdf.js render tasks in progress
  #drawCount = 0; // increases with every draw, so stale draws can stop early
  #pageNumber = 1;
  #pageCount = 0;
  #closed = false;

  // getInputBytes / getOutputBytes: async functions returning Uint8Arrays.
  constructor({ getInputBytes, getOutputBytes }) {
    this.getInputBytes = getInputBytes;
    this.getOutputBytes = getOutputBytes;
    this.element = this.#build();
  }

  #build() {
    this.originalCanvas = el('canvas', { 'aria-label': 'Original page' });
    this.monoCanvas = el('canvas', { 'aria-label': 'Black-and-white page' });
    this.pages = el('div', { class: 'preview-pages', onclick: () => this.#toggleZoom() },
      el('figure', {}, el('figcaption', {}, 'Original'), this.originalCanvas),
      el('figure', {}, el('figcaption', {}, 'Black and white'), this.monoCanvas));
    this.previousButton = el('button', { type: 'button', class: 'button small', onclick: () => this.show(this.#pageNumber - 1) }, '‹ Previous');
    this.nextButton = el('button', { type: 'button', class: 'button small', onclick: () => this.show(this.#pageNumber + 1) }, 'Next ›');
    this.pageLabel = el('span', { class: 'page-label', 'aria-live': 'polite' }, '');
    this.photocopyBox = el('input', { type: 'checkbox', onchange: () => this.show(this.#pageNumber) });
    this.message = el('p', { class: 'preview-message' }, 'Loading preview…');
    return el('section', { class: 'preview', 'aria-label': 'Preview' },
      this.message,
      this.pages,
      el('div', { class: 'preview-nav' }, this.previousButton, this.pageLabel, this.nextButton),
      el('label', { class: 'preview-options' }, this.photocopyBox, 'Photocopy view'));
  }

  async open() {
    try {
      const [input, output] = await Promise.all([this.getInputBytes(), this.getOutputBytes()]);
      this.#tasks = [await openDocument(input), await openDocument(output)];
      this.#documents = await Promise.all(this.#tasks.map((task) => task.promise));
      if (this.#closed) return;
      this.#pageCount = this.#documents[1].numPages;
      this.message.hidden = true;
      await this.show(1);
    } catch (error) {
      if (!this.#closed) this.message.textContent = `The preview could not be shown: ${error?.message ?? error}`;
    }
  }

  async show(pageNumber) {
    if (this.#closed || this.#documents.length < 2) return;
    this.#pageNumber = Math.min(Math.max(1, pageNumber), this.#pageCount);
    this.pageLabel.textContent = `Page ${this.#pageNumber} of ${this.#pageCount}`;
    this.previousButton.disabled = this.#pageNumber <= 1;
    this.nextButton.disabled = this.#pageNumber >= this.#pageCount;

    this.#cancelRenders();
    const drawNumber = ++this.#drawCount;
    try {
      await Promise.all([
        this.#draw(this.#documents[0], this.originalCanvas, drawNumber, false),
        this.#draw(this.#documents[1], this.monoCanvas, drawNumber, this.photocopyBox.checked),
      ]);
    } catch (error) {
      if (error?.name !== 'RenderingCancelledException' && !this.#closed) {
        this.message.hidden = false;
        this.message.textContent = `This page could not be drawn: ${error?.message ?? error}`;
      }
    }
  }

  async #draw(pdf, canvas, drawNumber, photocopy) {
    if (this.#pageNumber > pdf.numPages) {
      canvas.width = 0;
      return;
    }
    const page = await pdf.getPage(this.#pageNumber);
    if (drawNumber !== this.#drawCount) return;
    const viewport = page.getViewport({ scale: this.#scaleFor(page, canvas) });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    // Passing canvasContext keeps the drawing on this page, so the photocopy
    // view can read the pixels back afterwards.
    const render = page.render({ canvasContext: context, viewport });
    this.#renders.push(render);
    await render.promise;
    if (photocopy && drawNumber === this.#drawCount) applyThreshold(context, canvas.width, canvas.height);
    page.cleanup();
  }

  // Picks a scale that fills the canvas's column at the screen's pixel
  // density, but never more than MAX_PIXELS.
  #scaleFor(page, canvas) {
    const base = page.getViewport({ scale: 1 });
    const cssWidth = canvas.parentElement?.clientWidth || 300;
    const density = Math.min(window.devicePixelRatio || 1, 2);
    let scale = (cssWidth * density) / base.width;
    const pixels = base.width * base.height * scale * scale;
    if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
    return scale;
  }

  #toggleZoom() {
    this.pages.classList.toggle('zoomed');
    this.show(this.#pageNumber);
  }

  #cancelRenders() {
    for (const render of this.#renders) render.cancel();
    this.#renders = [];
  }

  // Frees the documents and the canvas memory.
  async close() {
    this.#closed = true;
    this.#cancelRenders();
    for (const canvas of [this.originalCanvas, this.monoCanvas]) {
      canvas.width = 0;
      canvas.height = 0;
    }
    const tasks = this.#tasks;
    this.#tasks = [];
    this.#documents = [];
    await Promise.allSettled(tasks.map((task) => task.destroy()));
  }
}

// Every pixel becomes black or white: light greys disappear, darker ones
// turn solid, roughly as on a photocopy.
function applyThreshold(context, width, height) {
  if (width === 0 || height === 0) return;
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  for (let index = 0; index < data.length; index += 4) {
    const lightness = 0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2];
    const value = lightness < 128 ? 0 : 255;
    data[index] = value;
    data[index + 1] = value;
    data[index + 2] = value;
  }
  context.putImageData(image, 0, 0);
}
