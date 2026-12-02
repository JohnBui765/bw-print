// js/app.js — wires the page together.
//
// The idea is the iPhone document scanner's: one big page, three filters
// (Original, B&W, Greyscale) and Save. Each chosen PDF becomes an "entry".
// The converter makes its B&W and Greyscale versions in a Web Worker, the
// file on screen first (see js/ui/schedule.js). This file keeps the state of
// the screen (which file, which filter) and redraws whatever depends on it.

import { compareText } from './check/textcompare.js';
import { Converter } from './ui/converter.js';
import { Details } from './ui/details.js';
import { FileList } from './ui/filelist.js';
import { checksFailed, errorText, outputName, scanNote, variantStatusText } from './ui/format.js';
import { setUpInstallButton, setUpInstallTip } from './ui/install.js';
import { loadPdfjs } from './ui/pdfjs.js';
import { canShareType, downloadBytes, preloadZip, shareBytes, zipFiles } from './ui/save.js';
import { isFresh, newVariant, saveAllState, settingsKey, variantFor } from './ui/schedule.js';
import { defaultSettings, loadSettings, sanitiseSettings, saveSettings } from './ui/settings.js';
import { startServiceWorker } from './ui/update.js';
import { Viewer } from './ui/viewer.js';

const byId = (id) => document.getElementById(id);

// Everything the screen shows follows from this state.
const state = {
  entries: [],
  currentId: null,
  filter: 'bw', // 'original', 'bw' or 'greyscale'
  settings: loadSettings(),
  saveAllWanted: false, // "Save all" asked for files that need updating first
  photocopy: false,
};
let nextId = 1;
let shownEntryId = null;

const share = {
  pdf: canShareType('application/pdf', 'test.pdf'),
  zip: canShareType('application/zip', 'test.zip'),
};

const converter = new Converter({
  getEntries: () => state.entries,
  getContext: () => ({
    currentId: state.currentId,
    filter: state.filter,
    key: currentKey(),
    settings: state.settings,
    saveAllWanted: state.saveAllWanted,
  }),
  onChange: scheduleRender,
  checkText,
  onDone: (entry, variant) => {
    // Tests count finished conversions here.
    document.body.dataset.conversions = String(Number(document.body.dataset.conversions ?? 0) + 1);
    viewer.forget(`${entry.id}:${variant}:`);
  },
});

const viewer = new Viewer({
  frame: byId('page-frame'),
  onDrawn: ({ pageNumber, pageCount }) => {
    showPager(pageNumber, pageCount);
    byId('viewer').dataset.error = '';
    scheduleRender(); // clears an old "could not be drawn" message
  },
  onError: (error) => {
    byId('viewer').dataset.error = 'true';
    byId('page-overlay').hidden = false;
    byId('page-overlay').textContent = `This page could not be drawn: ${error?.message ?? error}`;
  },
});

const fileList = new FileList(byId('file-list'), {
  onSelect: (entry) => selectEntry(entry.id),
  onRemove: removeEntry,
  onRetry: retryEntry,
});

const details = new Details(byId('details'), {
  onSettings: (changes) => updateSettings(changes),
  onReset: () => updateSettings(defaultSettings()),
  onPhotocopy: (on) => {
    state.photocopy = on;
    viewer.setPhotocopy(on);
  },
});

const updates = startServiceWorker({
  banner: byId('update-banner'),
  button: byId('update-button'),
  note: byId('update-note'),
  isBusy: () => converter.busy,
});

setUpInstallButton(byId('install-button'));
setUpInstallTip(byId('install-tip'), byId('install-tip-dismiss'));
preloadZip();
connectControls();
render();

// ---------------------------------------------------------------- files

function addFiles(fileList) {
  const pdfs = [...fileList].filter((file) => /\.pdf$/i.test(file.name) || file.type === 'application/pdf');
  for (const file of pdfs) {
    const entry = {
      id: nextId++,
      file,
      name: file.name,
      size: file.size,
      variants: { bw: newVariant(), greyscale: newVariant() },
    };
    state.entries.push(entry);
    if (state.currentId === null) state.currentId = entry.id;
  }
  render();
  converter.run();
}

function currentEntry() {
  return state.entries.find((entry) => entry.id === state.currentId) ?? null;
}

function selectEntry(id) {
  if (state.currentId === id) return;
  state.currentId = id;
  render();
  converter.run(); // the file on screen goes first
}

function removeEntry(entry) {
  converter.forget(entry);
  viewer.forget(`${entry.id}:`);
  const index = state.entries.indexOf(entry);
  state.entries.splice(index, 1);
  entry.variants = { bw: newVariant(), greyscale: newVariant() }; // drop the bytes
  if (state.currentId === entry.id) {
    const neighbour = state.entries[Math.min(index, state.entries.length - 1)] ?? null;
    state.currentId = neighbour?.id ?? null;
  }
  render();
  converter.run();
}

// "Convert again" after a failure or Cancel.
function retryEntry(entry) {
  for (const variant of Object.values(entry.variants)) {
    variant.blockedKey = null;
    if (variant.status === 'error' || variant.status === 'cancelled') variant.status = variant.bytes ? 'done' : 'waiting';
    variant.error = null;
  }
  render();
  converter.run();
}

// Runs on this page after the worker has finished: compares the words of
// the original and the new version with pdf.js.
async function checkText(entry, result) {
  try {
    const input = new Uint8Array(await entry.file.arrayBuffer());
    const { pdfjsLib, documentParams } = await loadPdfjs();
    result.report.checks.text = await compareText(pdfjsLib, input, result.bytes, documentParams);
  } catch (error) {
    // Keep the converted file; only the check is missing.
    result.report.checks.text = { ok: false, status: 'failed', pages: [], message: `The text check could not run: ${error?.message ?? error}` };
  }
}

// ---------------------------------------------------------------- settings

function currentKey() {
  return settingsKey(state.settings);
}

function updateSettings(changes) {
  state.settings = sanitiseSettings({ ...state.settings, ...changes });
  saveSettings(state.settings);
  render();
  converter.settingsChanged();
}

// ---------------------------------------------------------------- saving

// Called straight from a tap: nothing is awaited before share() or the download.
function saveCurrent() {
  const entry = currentEntry();
  const variant = variantFor(state.filter);
  if (!entry || !variant) return;
  const result = entry.variants[variant];
  if (!isFresh(result, currentKey())) return;
  const name = outputName(entry.name, variant);
  if (share.pdf) shareBytes(result.bytes, name, 'application/pdf');
  else downloadBytes(result.bytes, name, 'application/pdf');
}

function saveAll() {
  const variant = variantFor(state.filter);
  const status = saveAllState(state.entries, state.filter, currentKey());
  if (!variant) return;
  if (!status.ready) {
    // Some files need converting (or updating) first; the button says so.
    state.saveAllWanted = true;
    render();
    converter.run();
    return;
  }
  try {
    const files = status.entries.map((entry) => ({ name: outputName(entry.name, variant), bytes: entry.variants[variant].bytes }));
    const zip = zipFiles(files);
    if (share.zip) shareBytes(zip.bytes, zip.name, 'application/zip');
    else downloadBytes(zip.bytes, zip.name, 'application/zip');
  } catch (error) {
    alert(error.message);
  }
}

// ---------------------------------------------------------------- drawing the screen

let renderQueued = false;

// Progress arrives page by page; drawing the screen once per frame is enough.
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function render() {
  const key = currentKey();
  const entry = currentEntry();
  const hasFiles = state.entries.length > 0;

  document.body.classList.toggle('has-files', hasFiles);
  byId('workspace').classList.toggle('with-sidebar', hasFiles);
  byId('sidebar').hidden = !hasFiles;
  byId('empty-state').hidden = hasFiles;
  byId('viewer').hidden = !hasFiles;
  byId('cancel-button').hidden = !converter.busy;
  byId('details-button').disabled = !entry;
  fileList.render(state.entries, { currentId: state.currentId, filter: state.filter, key });

  renderStage(entry, key);
  renderBottomBar(entry, key);
  details.update({ ...detailsView(entry, key), settings: state.settings, photocopy: state.photocopy });
  updates?.refresh();
}

// The page on screen, and the lines under it.
function renderStage(entry, key) {
  const overlay = byId('page-overlay');
  const note = byId('viewer-note');
  const warning = byId('viewer-warning');
  const problem = byId('viewer-problem');
  if (!entry) {
    viewer.clear();
    shownEntryId = null;
    showPager(0, 0);
    return;
  }

  const variant = variantFor(state.filter);
  const result = variant ? entry.variants[variant] : null;
  const fresh = result ? isFresh(result, key) : true;
  const blocked = result ? result.blockedKey === key : false;

  // What to draw: the chosen version when it exists (even if out of date),
  // otherwise the original while the new version is being made.
  const source = result?.bytes ? variantSource(entry, variant, result.bytes) : originalSource(entry);
  if (entry.id !== shownEntryId) {
    shownEntryId = entry.id;
    viewer.show(source, 1);
  } else if (viewer.sourceId !== source.id) {
    viewer.show(source);
  }
  byId('viewer').dataset.shows = source.label;
  byId('viewer').dataset.fresh = String(fresh);

  const waiting = result && !fresh && !blocked;
  overlay.hidden = !waiting && byId('viewer').dataset.error !== 'true';
  if (waiting) overlay.textContent = variantStatusText(result, variant, false);

  problem.hidden = !blocked;
  if (blocked) byId('problem-text').textContent = result.status === 'error' ? errorText(result.error) : 'Cancelled.';

  const noteText = result?.report ? scanNote(result.report, variant) : null;
  note.hidden = !noteText;
  note.textContent = noteText ?? '';
  warning.hidden = !(fresh && result?.report && checksFailed(result.report));
}

function renderBottomBar(entry, key) {
  for (const button of document.querySelectorAll('[data-filter]')) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === state.filter));
  }
  const darkness = byId('darkness');
  if (document.activeElement !== darkness) darkness.value = String(state.settings.scanDarkness);

  const variant = variantFor(state.filter);
  const save = byId('save-button');
  save.textContent = share.pdf ? 'Save or print…' : 'Save';
  save.disabled = !entry || !variant || !isFresh(entry.variants[variant], key);

  const saveAllButton = byId('save-all-button');
  saveAllButton.hidden = state.entries.length < 2;
  const status = saveAllState(state.entries, state.filter, key);
  const preparing = state.saveAllWanted && !status.ready && status.waiting > 0;
  saveAllButton.textContent = preparing ? `Preparing… (${status.waiting} to go)` : 'Save all';
  saveAllButton.disabled = !variant || preparing || status.entries.length === 0;
}

function showPager(pageNumber, pageCount) {
  byId('page-label').textContent = pageCount ? `${pageNumber} of ${pageCount}` : '–';
  byId('previous-page').disabled = pageNumber <= 1;
  byId('next-page').disabled = pageNumber >= pageCount;
}

// What the Details panel shows: the chosen version's report (B&W for Original).
function detailsView(entry, key) {
  if (!entry) return { entry: null, variant: 'bw', report: null, waitingText: '' };
  const variant = variantFor(state.filter) ?? 'bw';
  const result = entry.variants[variant];
  const fresh = isFresh(result, key);
  return {
    entry,
    variant,
    report: fresh ? result.report : null,
    waitingText: fresh ? '' : variantStatusText(result, variant, false),
  };
}

// Sources for the viewer: an id that changes whenever the bytes change.
function originalSource(entry) {
  return {
    id: `${entry.id}:original`,
    label: 'original',
    getBytes: async () => new Uint8Array(await entry.file.arrayBuffer()),
  };
}

const bytesIds = new WeakMap();
let nextBytesId = 1;

function variantSource(entry, variant, bytes) {
  if (!bytesIds.has(bytes)) bytesIds.set(bytes, nextBytesId++);
  return { id: `${entry.id}:${variant}:${bytesIds.get(bytes)}`, label: variant, getBytes: async () => bytes };
}

// ---------------------------------------------------------------- controls

function connectControls() {
  byId('file-input').addEventListener('change', (event) => {
    addFiles(event.target.files);
    event.target.value = ''; // so choosing the same file again works
  });
  for (const button of document.querySelectorAll('[data-filter]')) {
    button.addEventListener('click', () => {
      state.filter = button.dataset.filter;
      render();
      converter.run();
    });
  }
  byId('previous-page').addEventListener('click', () => viewer.goTo(viewer.pageNumber - 1));
  byId('next-page').addEventListener('click', () => viewer.goTo(viewer.pageNumber + 1));
  byId('save-button').addEventListener('click', saveCurrent);
  byId('save-all-button').addEventListener('click', saveAll);
  byId('cancel-button').addEventListener('click', () => {
    converter.cancelAll();
    render();
  });
  byId('problem-retry').addEventListener('click', () => {
    const entry = currentEntry();
    if (entry) retryEntry(entry);
  });
  byId('details-button').addEventListener('click', () => details.open());
  byId('warning-details').addEventListener('click', () => details.open());
  connectDarknessSlider(byId('darkness'));
  connectKeyboard();
  acceptDroppedFiles();
}

// The Lighter/Darker slider: settings change when the thumb is let go.
function connectDarknessSlider(slider) {
  let timer = null;
  slider.addEventListener('change', () => {
    clearTimeout(timer);
    timer = setTimeout(() => updateSettings({ scanDarkness: Number(slider.value) }), 250);
  });
}

// Left and right arrow keys turn the pages (unless a control is being used).
function connectKeyboard() {
  document.addEventListener('keydown', (event) => {
    if (details.isOpen || event.altKey || event.ctrlKey || event.metaKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (event.key === 'ArrowLeft') viewer.goTo(viewer.pageNumber - 1);
    else if (event.key === 'ArrowRight') viewer.goTo(viewer.pageNumber + 1);
    else return;
    event.preventDefault();
  });
}

// On a laptop, PDFs can be dropped anywhere on the window.
function acceptDroppedFiles() {
  const overlay = byId('drop-overlay');
  let depth = 0;
  const carriesFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
  document.addEventListener('dragenter', (event) => {
    if (!carriesFiles(event)) return;
    depth += 1;
    overlay.hidden = false;
  });
  document.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) overlay.hidden = true;
  });
  document.addEventListener('dragover', (event) => event.preventDefault());
  document.addEventListener('drop', (event) => {
    event.preventDefault();
    depth = 0;
    overlay.hidden = true;
    addFiles(event.dataTransfer?.files ?? []);
  });
}
