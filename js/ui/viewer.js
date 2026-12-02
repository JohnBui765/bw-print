// js/ui/viewer.js
//
// The big preview: one page of one PDF, drawn by pdf.js into a canvas that
// fits the space available. Opening a PDF with pdf.js takes a moment, so the
// last few documents stay open: switching between Original, B&W and
// Greyscale is then instant. A page is drawn into a fresh canvas that only
// replaces the old one once it is finished, so the picture never flickers.
// "Photocopy view" turns the drawn page into pure black and white, roughly
// what survives a photocopier.

import { openDocument } from './pdfjs.js';

const MAX_PIXELS = 6_000_000; // far below the iPhone's 16-megapixel canvas limit
const KEEP_OPEN = 3; // documents kept open: Original, B&W, Greyscale

export class Viewer {
  #open = new Map(); // source id -> pdf.js loading task
  #source = null; // { id, label, getBytes }
  #pageNumber = 1;
  #pageCount = 0;
  #drawCount = 0; // increases with every draw, so a stale draw stops early
  #render = null; // the pdf.js render task in progress
  #photocopy = false;

  // frame: the element the canvas lives in (it decides the size).
  // onDrawn({ pageNumber, pageCount, label }) after each finished draw.
  // onError(error) when a page can't be drawn.
  constructor({ frame, onDrawn, onError }) {
    this.frame = frame;
    this.onDrawn = onDrawn;
    this.onError = onError;
    if ('ResizeObserver' in window) new ResizeObserver(debounce(() => this.redraw(), 150)).observe(frame);
  }

  get pageNumber() {
    return this.#pageNumber;
  }

  get pageCount() {
    return this.#pageCount;
  }

  get sourceId() {
    return this.#source?.id ?? null;
  }

  // Shows a document: source = { id, label, getBytes() -> Promise<Uint8Array> }.
  // The id must change whenever the bytes change.
  show(source, pageNumber = this.#pageNumber) {
    this.#source = source;
    this.#pageNumber = pageNumber;
    return this.redraw();
  }

  goTo(pageNumber) {
    this.#pageNumber = Math.max(1, Math.min(pageNumber, this.#pageCount || 1));
    return this.redraw();
  }

  setPhotocopy(on) {
    this.#photocopy = on;
    return this.redraw();
  }

  async redraw() {
    const source = this.#source;
    if (!source) return;
    const drawNumber = ++this.#drawCount;
    this.#render?.cancel();
    try {
      const pdf = await this.#documentFor(source);
      if (drawNumber !== this.#drawCount) return;
      this.#pageCount = pdf.numPages;
      this.#pageNumber = Math.max(1, Math.min(this.#pageNumber, pdf.numPages));
      const page = await pdf.getPage(this.#pageNumber);
      if (drawNumber !== this.#drawCount) return;
      const canvas = await this.#draw(page);
      page.cleanup();
      if (drawNumber !== this.#drawCount) return releaseCanvas(canvas);
      this.#swapIn(canvas);
      this.frame.dataset.drawn = source.label;
      this.onDrawn?.({ pageNumber: this.#pageNumber, pageCount: this.#pageCount, label: source.label });
    } catch (error) {
      if (error?.name === 'RenderingCancelledException' || drawNumber !== this.#drawCount) return;
      this.onError?.(error);
    }
  }

  // Closes the documents whose id starts with `prefix` (a removed file, or a
  // variant that has new bytes), except the one on screen.
  forget(prefix) {
    for (const id of [...this.#open.keys()]) {
      if (id.startsWith(prefix) && id !== this.#source?.id) this.#close(id);
    }
  }

  // Empties the viewer and frees all its memory.
  clear() {
    this.#drawCount += 1;
    this.#render?.cancel();
    this.#source = null;
    this.#pageCount = 0;
    for (const id of [...this.#open.keys()]) this.#close(id);
    const canvas = this.frame.querySelector('canvas');
    if (canvas) {
      canvas.remove();
      releaseCanvas(canvas);
    }
    delete this.frame.dataset.drawn;
  }

  async #documentFor(source) {
    if (!this.#open.has(source.id)) {
      // Stored at once (as a promise), so two quick redraws open it only once.
      this.#open.set(source.id, source.getBytes().then((bytes) => openDocument(bytes)));
      this.#closeOldest();
    }
    // Most recently used goes to the end of the Map's order.
    const task = this.#open.get(source.id);
    this.#open.delete(source.id);
    this.#open.set(source.id, task);
    return (await task).promise;
  }

  #closeOldest() {
    while (this.#open.size > KEEP_OPEN) {
      const oldest = this.#open.keys().next().value;
      if (oldest === this.#source?.id) break;
      this.#close(oldest);
    }
  }

  #close(id) {
    const task = this.#open.get(id);
    this.#open.delete(id);
    Promise.resolve(task).then((loading) => loading.destroy()).catch(() => {});
  }

  async #draw(page) {
    const viewport = page.getViewport({ scale: this.#scaleFor(page) });
    const canvas = document.createElement('canvas');
    canvas.className = 'page-canvas';
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    canvas.setAttribute('aria-label', `Page ${this.#pageNumber} of ${this.#pageCount}`);
    const context = canvas.getContext('2d', { willReadFrequently: this.#photocopy });
    // Passing canvasContext keeps the drawing on this page, so the photocopy
    // view can read the pixels back afterwards.
    this.#render = page.render({ canvasContext: context, viewport });
    await this.#render.promise;
    this.#render = null;
    if (this.#photocopy) applyThreshold(context, canvas.width, canvas.height);
    return canvas;
  }

  // The scale that fits the page inside the frame at the screen's pixel
  // density (at most 2x), and never more than MAX_PIXELS.
  #scaleFor(page) {
    const base = page.getViewport({ scale: 1 });
    const style = getComputedStyle(this.frame);
    const width = Math.max(100, this.frame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const height = this.frame.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const fit = height > 100 ? Math.min(width / base.width, height / base.height) : width / base.width;
    const density = Math.min(window.devicePixelRatio || 1, 2);
    let scale = fit * density;
    const pixels = base.width * base.height * scale * scale;
    if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
    // The canvas is shown at its fitted CSS size; extra pixels are for sharpness.
    this.frame.style.setProperty('--page-width', `${Math.floor(base.width * fit)}px`);
    return scale;
  }

  #swapIn(canvas) {
    const old = this.frame.querySelector('canvas');
    if (old) {
      old.replaceWith(canvas);
      releaseCanvas(old);
    } else {
      this.frame.prepend(canvas);
    }
  }
}

// Every pixel becomes black or white: light greys disappear, darker ones
// turn solid, roughly as on a photocopy.
function applyThreshold(context, width, height) {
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

// Setting a canvas's size to zero frees its memory at once (important on iPhone).
function releaseCanvas(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

function debounce(action, wait) {
  let timer = null;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(action, wait);
  };
}
