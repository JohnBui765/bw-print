// js/ui/filelist.js
//
// The list of chosen files. Each file gets a card showing its name, size,
// status and progress, plus buttons that depend on the status (Save,
// Details, Convert again, Remove). "Details" opens the preview and the
// report; closing it frees the preview's memory.
//
// The list only draws: what the buttons do is decided by the handlers that
// js/app.js passes in.

import { el } from './dom.js';
import { formatSize, statusText } from './format.js';
import { Preview } from './preview.js';
import { renderReport } from './report.js';

export class FileListView {
  #cards = new Map(); // entry.id -> { card, status, progress, actions, body, preview }

  // handlers: { onSave(entry, how), onConvertAgain(entry), onRemove(entry),
  //             getInputBytes(entry), shareAvailable }
  constructor(list, emptyState, handlers) {
    this.list = list;
    this.emptyState = emptyState;
    this.handlers = handlers;
  }

  add(entry) {
    const name = el('div', { class: 'file-name' }, entry.name);
    const status = el('div', { class: 'file-status', role: 'status' });
    const progress = el('progress', { max: 1, value: 0, hidden: true });
    const actions = el('div', { class: 'file-actions' });
    const body = el('div', { class: 'file-body', hidden: true });
    const card = el('li', { class: 'file', 'data-id': entry.id },
      el('div', { class: 'file-head' }, name, status, progress), actions, body);
    this.#cards.set(entry.id, { card, status, progress, actions, body, preview: null, shownStatus: null });
    this.list.append(card);
    this.emptyState.hidden = true;
    this.update(entry);
  }

  update(entry) {
    const view = this.#cards.get(entry.id);
    if (!view) return; // removed while it was converting
    view.card.dataset.status = entry.status;
    view.status.textContent = `${formatSize(entry.size)} · ${statusText(entry)}`;
    showProgress(view.progress, entry);
    if (view.shownStatus !== entry.status) {
      view.shownStatus = entry.status;
      this.#showActions(view, entry);
      if (entry.status !== 'done') this.#closeBody(view);
    }
  }

  remove(entry) {
    const view = this.#cards.get(entry.id);
    if (!view) return;
    this.#closeBody(view);
    view.card.remove();
    this.#cards.delete(entry.id);
    this.emptyState.hidden = this.#cards.size > 0;
  }

  #showActions(view, entry) {
    const { onSave, onConvertAgain, onRemove, shareAvailable } = this.handlers;
    const button = (label, onclick, kind = 'secondary') =>
      el('button', { type: 'button', class: `button small ${kind}`, onclick }, label);

    const buttons = [];
    if (entry.status === 'done') {
      if (shareAvailable) {
        buttons.push(button('Save or print…', () => onSave(entry, 'share'), 'primary'));
        buttons.push(button('Download', () => onSave(entry, 'download')));
      } else {
        buttons.push(button('Download', () => onSave(entry, 'download'), 'primary'));
      }
      buttons.push(button('Details', () => this.#toggleBody(view, entry)));
    }
    if (entry.status === 'done' || entry.status === 'error' || entry.status === 'cancelled') {
      buttons.push(button('Convert again', () => onConvertAgain(entry)));
    }
    buttons.push(button('Remove', () => onRemove(entry), 'quiet'));
    view.actions.replaceChildren(...buttons);
  }

  #toggleBody(view, entry) {
    if (view.body.hidden) this.#openBody(view, entry);
    else this.#closeBody(view);
  }

  #openBody(view, entry) {
    const preview = new Preview({
      getInputBytes: () => this.handlers.getInputBytes(entry),
      getOutputBytes: async () => entry.outputBytes,
    });
    view.preview = preview;
    view.body.replaceChildren(preview.element, renderReport(entry.report));
    view.body.hidden = false;
    preview.open();
  }

  #closeBody(view) {
    view.preview?.close();
    view.preview = null;
    view.body.hidden = true;
    view.body.replaceChildren();
  }
}

function showProgress(progress, entry) {
  const pageCount = entry.progress?.pageCount ?? 0;
  const converting = entry.status === 'converting' && pageCount > 0;
  progress.hidden = !converting;
  if (converting) {
    progress.max = pageCount;
    progress.value = entry.progress.page;
  }
}
