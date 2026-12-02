// js/app.js — wires the page together.
//
// The flow: the user chooses PDFs -> each becomes an "entry" in the file list
// -> the queue converts them one at a time in a Web Worker -> on this page,
// pdf.js checks that the words are unchanged -> the user saves, shares or
// zips the results. The modules in js/ui/ each do one part; this file only
// connects them.

import { compareText } from './check/textcompare.js';
import { ConversionQueue } from './ui/converter.js';
import { FileListView } from './ui/filelist.js';
import { outputName } from './ui/format.js';
import { setUpInstallTip } from './ui/installtip.js';
import { loadPdfjs } from './ui/pdfjs.js';
import { canShareType, downloadBytes, preloadZip, shareBytes, zipFiles } from './ui/save.js';
import { bindSettingsForm } from './ui/settings.js';
import { startServiceWorker } from './ui/update.js';

const byId = (id) => document.getElementById(id);

const entries = [];
let nextId = 1;
let settings = bindSettingsForm(byId('settings-form'), byId('settings-reset'), (changed) => {
  settings = changed;
});

const share = {
  pdf: canShareType('application/pdf', 'test.pdf'),
  zip: canShareType('application/zip', 'test.zip'),
};

const queue = new ConversionQueue({
  onChange: (entry) => {
    fileList.update(entry);
    refreshControls();
  },
  getSettings: () => settings,
  afterConvert: checkText,
});

const fileList = new FileListView(byId('file-list'), byId('empty-state'), {
  shareAvailable: share.pdf,
  onSave: saveEntry,
  onConvertAgain: (entry) => queue.add(entry),
  onRemove: removeEntry,
  getInputBytes: async (entry) => new Uint8Array(await entry.file.arrayBuffer()),
});

const updates = startServiceWorker({
  banner: byId('update-banner'),
  button: byId('update-button'),
  note: byId('update-note'),
  isBusy: () => queue.busy,
});

setUpInstallTip(byId('install-tip'), byId('install-tip-dismiss'));
preloadZip();

byId('file-input').addEventListener('change', (event) => {
  addFiles(event.target.files);
  event.target.value = ''; // so choosing the same file again works
});
byId('cancel-button').addEventListener('click', () => queue.cancelAll());
byId('zip-button').addEventListener('click', saveAllAsZip);
acceptDroppedFiles();

function addFiles(files) {
  for (const file of files) {
    const entry = { id: nextId++, file, name: file.name, size: file.size, status: 'waiting' };
    entries.push(entry);
    fileList.add(entry);
    queue.add(entry);
  }
}

// Runs on this page after the worker has finished: compares the words of
// the original and the black-and-white version with pdf.js.
async function checkText(entry) {
  try {
    const input = new Uint8Array(await entry.file.arrayBuffer());
    const { pdfjsLib, documentParams } = await loadPdfjs();
    entry.report.checks.text = await compareText(pdfjsLib, input, entry.outputBytes, documentParams);
  } catch (error) {
    // Keep the converted file; only the check is missing.
    entry.report.checks.text = { ok: false, status: 'failed', pages: [], message: `The text check could not run: ${error?.message ?? error}` };
  }
}

// Called straight from a tap: no waiting before share() or the download.
function saveEntry(entry, how) {
  const name = outputName(entry.name);
  if (how === 'share') shareBytes(entry.outputBytes, name, 'application/pdf');
  else downloadBytes(entry.outputBytes, name, 'application/pdf');
}

function saveAllAsZip() {
  const done = entries.filter((entry) => entry.status === 'done');
  if (done.length === 0) return;
  try {
    const zip = zipFiles(done.map((entry) => ({ name: outputName(entry.name), bytes: entry.outputBytes })));
    if (share.zip) shareBytes(zip.bytes, zip.name, 'application/zip');
    else downloadBytes(zip.bytes, zip.name, 'application/zip');
  } catch (error) {
    alert(error.message);
  }
}

function removeEntry(entry) {
  queue.remove(entry);
  fileList.remove(entry);
  entries.splice(entries.indexOf(entry), 1);
  entry.outputBytes = null;
  entry.report = null;
  refreshControls();
}

// Cancel shows only while something is converting; "All as .zip" only when
// at least two files are done.
function refreshControls() {
  byId('cancel-button').hidden = !queue.busy;
  byId('zip-button').hidden = entries.filter((entry) => entry.status === 'done').length < 2;
  updates?.refresh();
}

// On a laptop, PDFs can also be dragged onto the page.
function acceptDroppedFiles() {
  document.addEventListener('dragover', (event) => event.preventDefault());
  document.addEventListener('drop', (event) => {
    event.preventDefault();
    const pdfs = [...(event.dataTransfer?.files ?? [])].filter((file) => /\.pdf$/i.test(file.name) || file.type === 'application/pdf');
    if (pdfs.length > 0) addFiles(pdfs);
  });
}
