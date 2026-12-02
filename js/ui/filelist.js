// js/ui/filelist.js
//
// The list of chosen files: a sidebar on a laptop, a scrolling row on a
// phone. Each file shows its name and what is happening to the version on
// screen (B&W or Greyscale). Tapping a file shows it; "Convert again"
// appears after a failure or Cancel; × removes the file.
// Items are updated in place (not rebuilt), so keyboard focus is kept.

import { el } from './dom.js';
import { variantStatusText } from './format.js';
import { isFresh, variantFor } from './schedule.js';

export class FileList {
  #items = new Map(); // entry id -> { item, select, name, status, retry }

  // list: the <ul>. onSelect(entry), onRemove(entry), onRetry(entry).
  constructor(list, { onSelect, onRemove, onRetry }) {
    this.list = list;
    this.onSelect = onSelect;
    this.onRemove = onRemove;
    this.onRetry = onRetry;
  }

  // Brings the list up to date. view: { currentId, filter, key }.
  render(entries, view) {
    const ids = new Set(entries.map((entry) => entry.id));
    for (const [id, parts] of this.#items) {
      if (!ids.has(id)) {
        parts.item.remove();
        this.#items.delete(id);
      }
    }
    for (const entry of entries) {
      const parts = this.#items.get(entry.id) ?? this.#create(entry);
      this.#update(parts, entry, view);
    }
  }

  #create(entry) {
    const name = el('span', { class: 'file-name' }, entry.name);
    const status = el('span', { class: 'file-status' });
    const select = el('button', { type: 'button', class: 'file-select', onclick: () => this.onSelect(entry) }, name, status);
    const retry = el('button', { type: 'button', class: 'file-retry', onclick: () => this.onRetry(entry) }, 'Convert again');
    const remove = el('button', {
      type: 'button',
      class: 'file-remove',
      'aria-label': `Remove ${entry.name}`,
      title: 'Remove',
      onclick: () => this.onRemove(entry),
    }, '×');
    const item = el('li', { class: 'file', 'data-id': entry.id }, select, retry, remove);
    this.list.append(item);
    const parts = { item, select, name, status, retry };
    this.#items.set(entry.id, parts);
    return parts;
  }

  #update(parts, entry, { currentId, filter, key }) {
    const variant = variantFor(filter) ?? 'bw';
    const state = entry.variants[variant];
    const fresh = isFresh(state, key);
    const blocked = state.blockedKey === key;
    parts.item.dataset.status = state.status;
    parts.item.dataset.fresh = String(fresh);
    parts.select.setAttribute('aria-current', entry.id === currentId ? 'true' : 'false');
    parts.status.textContent = variantStatusText(state, variant, fresh);
    parts.retry.hidden = !blocked;
  }
}
