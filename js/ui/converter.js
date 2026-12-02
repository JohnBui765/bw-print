// js/ui/converter.js
//
// The conversion queue. Files wait in line and are converted one at a time,
// because a phone has limited memory. The engine runs in js/worker.js; this
// module starts that worker, sends it one file, listens for progress and
// stops it when the user taps Cancel.
//
// Each file is an "entry", a plain object the file list also uses:
//   { id, file, name, size, status, progress, outputBytes, report, error }
// status: waiting -> reading -> converting -> checking -> done
//         (or error / cancelled)

import { explainStartFailure } from './diagnose.js';

const workerUrl = new URL('../worker.js', import.meta.url);
const appFolder = new URL('../../', import.meta.url);

export class ConversionQueue {
  #waiting = [];
  #current = null;
  #worker = null;
  #pending = null; // the conversion the worker is doing: { id, resolve, reject, onProgress }
  #lastId = 0;

  // onChange(entry) runs after every status change.
  // getSettings() gives the settings for the next conversion.
  // afterConvert(entry) runs on the page once the worker is done (text check).
  constructor({ onChange, getSettings, afterConvert }) {
    this.onChange = onChange;
    this.getSettings = getSettings;
    this.afterConvert = afterConvert;
  }

  get busy() {
    return this.#current !== null || this.#waiting.length > 0;
  }

  add(entry) {
    this.#setStatus(entry, 'waiting');
    this.#waiting.push(entry);
    this.#startNext();
  }

  // Stops the file being converted and everything waiting behind it.
  cancelAll() {
    for (const entry of this.#waiting.splice(0)) this.#setStatus(entry, 'cancelled');
    if (this.#current) this.#current.cancelRequested = true;
    this.#stopWorker();
  }

  // Takes one file out of the queue (used when the user removes it).
  remove(entry) {
    this.#waiting = this.#waiting.filter((waiting) => waiting !== entry);
    if (this.#current === entry) {
      entry.cancelRequested = true;
      this.#stopWorker();
    }
  }

  async #startNext() {
    if (this.#current || this.#waiting.length === 0) return;
    const entry = this.#waiting.shift();
    this.#current = entry;
    try {
      await this.#convert(entry);
    } catch (error) {
      entry.error = { code: error.code ?? 'internal', message: error.message };
      this.#setStatus(entry, error.code === 'cancelled' ? 'cancelled' : 'error');
    } finally {
      this.#current = null;
      this.onChange(entry);
      this.#startNext();
    }
  }

  async #convert(entry) {
    entry.cancelRequested = false;
    entry.error = null;
    entry.report = null;
    entry.outputBytes = null;
    entry.progress = { page: 0, pageCount: 0 };
    this.#setStatus(entry, 'reading');
    const input = new Uint8Array(await entry.file.arrayBuffer());
    if (entry.cancelRequested) throw cancelledError();

    this.#setStatus(entry, 'converting');
    const result = await this.#convertInWorker(input, this.getSettings(), (progress) => {
      entry.progress = progress;
      this.onChange(entry);
    });
    entry.outputBytes = result.bytes;
    entry.report = result.report;

    this.#setStatus(entry, 'checking');
    await this.afterConvert(entry);
    this.#setStatus(entry, 'done');
  }

  #convertInWorker(bytes, settings, onProgress) {
    return new Promise((resolve, reject) => {
      const id = ++this.#lastId;
      this.#pending = { id, resolve, reject, onProgress };
      const worker = this.#ensureWorker();
      worker.postMessage({ type: 'convert', id, bytes: bytes.buffer, settings }, [bytes.buffer]);
    });
  }

  #ensureWorker() {
    if (this.#worker) return this.#worker;
    const worker = new Worker(workerUrl, { type: 'module' });
    worker.addEventListener('message', (event) => this.#onMessage(event.data));
    worker.addEventListener('error', (event) => {
      event.preventDefault();
      const pending = this.#pending;
      this.#worker?.terminate();
      this.#worker = null;
      if (event.message) {
        // The worker ran but crashed: the browser tells us how.
        this.#failIf(pending, 'internal', `The converter stopped (${event.message}).`);
        return;
      }
      // The worker never started (a file failed to load): find out which.
      explainStartFailure(appFolder).then((message) => this.#failIf(pending, 'cannot-start', message));
    });
    worker.addEventListener('messageerror', () => this.#fail('internal', 'A message from the converter was damaged.'));
    this.#worker = worker;
    return worker;
  }

  #onMessage(message) {
    const pending = this.#pending;
    if (!pending || message?.id !== pending.id) return;
    if (message.type === 'progress') {
      pending.onProgress({ page: message.page, pageCount: message.pageCount });
    } else if (message.type === 'done') {
      this.#pending = null;
      pending.resolve({ bytes: message.bytes, report: message.report });
    } else if (message.type === 'error') {
      this.#fail(message.code, message.message);
    }
  }

  #fail(code, message) {
    const pending = this.#pending;
    if (!pending) return;
    this.#pending = null;
    pending.reject(codedError(code, message));
  }

  // Fails `pending` only if it is still the conversion in progress (the
  // user may have cancelled it while the start failure was being checked).
  #failIf(pending, code, message) {
    if (pending && this.#pending === pending) this.#fail(code, message);
  }

  // Terminating the worker is the only sure way to stop a conversion midway.
  // A fresh worker is created for the next file.
  #stopWorker() {
    this.#fail('cancelled', 'Cancelled');
    this.#worker?.terminate();
    this.#worker = null;
  }

  #setStatus(entry, status) {
    entry.status = status;
    this.onChange(entry);
  }
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function cancelledError() {
  return codedError('cancelled', 'Cancelled');
}
