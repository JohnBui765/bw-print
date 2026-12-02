// js/ui/details.js
//
// The "Details" panel: everything the main screen keeps out of the way.
// The report of the version on screen (summary lines, then warnings, audit
// problems and text differences), the few settings that remain (emphasis,
// thinnest line, image contrast), and the photocopy view. It is a <dialog>,
// so Esc closes it and the keyboard stays inside while it is open.

import { renderReport } from './report.js';
import { el } from './dom.js';

const VARIANT_NAMES = { bw: 'B&W', greyscale: 'Greyscale' };

export class Details {
  #view = null; // what the panel shows: { entry, variant, report, waitingText }

  // dialog: the <dialog> element. onSettings(changes) when a setting changes,
  // onReset(), onPhotocopy(on).
  constructor(dialog, { onSettings, onReset, onPhotocopy }) {
    this.dialog = dialog;
    this.title = dialog.querySelector('#details-title');
    this.reportBox = dialog.querySelector('#details-report');
    this.form = dialog.querySelector('#details-form');

    dialog.querySelector('#details-close').addEventListener('click', () => this.close());
    // A tap on the dimmed background (outside the panel) closes it too.
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) this.close();
    });
    // Enter in a field must not submit (and close) anything.
    this.form.addEventListener('submit', (event) => event.preventDefault());
    this.form.addEventListener('input', () => this.#showValues());
    this.form.addEventListener('change', (event) => {
      if (event.target.name === 'photocopy') onPhotocopy(event.target.checked);
      else onSettings(this.#readForm());
    });
    dialog.querySelector('#details-reset').addEventListener('click', onReset);
  }

  get isOpen() {
    return this.dialog.open;
  }

  open() {
    if (typeof this.dialog.showModal === 'function') this.dialog.showModal();
    else this.dialog.setAttribute('open', '');
    this.#renderReport();
  }

  close() {
    if (typeof this.dialog.close === 'function') this.dialog.close();
    else this.dialog.removeAttribute('open');
  }

  // Keeps the panel in step with the screen. The report is only rebuilt when
  // it changed, so an open <details> inside it stays open.
  update({ entry, variant, report, waitingText, settings, photocopy }) {
    const changed = this.#view?.report !== report || this.#view?.waitingText !== waitingText || this.#view?.entry !== entry;
    this.#view = { entry, variant, report, waitingText };
    this.#showSettings(settings, photocopy);
    if (changed && this.isOpen) this.#renderReport();
  }

  #renderReport() {
    const view = this.#view;
    if (!view?.entry) {
      this.title.textContent = 'Details';
      this.reportBox.replaceChildren(el('p', { class: 'muted' }, 'Choose a PDF to see its report here.'));
      return;
    }
    this.title.textContent = `${view.entry.name}: ${VARIANT_NAMES[view.variant]}`;
    if (!view.report) {
      this.reportBox.replaceChildren(el('p', { class: 'muted' }, view.waitingText || 'The report appears when the conversion has finished.'));
      return;
    }
    this.reportBox.replaceChildren(renderReport(view.report));
  }

  #readForm() {
    const data = new FormData(this.form);
    return {
      emphasis: data.get('emphasis'),
      minLineWidth: data.get('minLineWidth'),
      imageContrast: data.get('imageContrast'),
    };
  }

  #showSettings(settings, photocopy) {
    const fields = this.form.elements;
    // Progress redraws the screen often: never overwrite the field in use.
    const set = (field, value) => {
      if (document.activeElement !== field) field.value = value;
    };
    set(fields.minLineWidth, String(settings.minLineWidth));
    set(fields.emphasis, settings.emphasis);
    set(fields.imageContrast, String(settings.imageContrast));
    fields.photocopy.checked = photocopy;
    this.#showValues();
  }

  // The little read-out next to the image contrast slider.
  #showValues() {
    const value = Number(this.form.elements.imageContrast.value);
    this.form.elements.imageContrastValue.value = value === 0 ? 'none' : `${Math.round(value * 100)}%`;
  }
}
