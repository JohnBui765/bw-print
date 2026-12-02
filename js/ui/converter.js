// js/ui/converter.js
//
// Runs conversions, one at a time, in the Web Worker (js/worker.js). Which
// conversion comes next is decided by schedule.js; this module only carries
// it out: it reads the file, sends it to the worker, follows its progress,
// runs the text check, and stores the result on the file's entry.
//
// Each file is an "entry": { id, file, name, size, variants: { bw, greyscale } }.
// Each variant: { status, key, blockedKey, bytes, report, error, progress }
// (see newVariant() in schedule.js).
//
// Stopping a conversion: the worker is first asked politely ("cancel"); the
// engine stops between two pages and keeps its scan cache. If it doesn't
// answer within a few seconds, the worker is terminated instead.

import { explainStartFailure } from './diagnose.js';
import { nextJob, PRESET_FOR } from './schedule.js';

const workerUrl = new URL('../worker.js', import.meta.url);
const appFolder = new URL('../../', import.meta.url);
const POLITE_CANCEL_MS = 4000;

export class Converter {
  #worker = null;
  #pending = null; // the request the worker is working on: { id, resolve, reject, onProgress }
  #lastId = 0;
  #running = null; // { entry, variant, key, stop } while a conversion runs
  #cancelTimer = null;

  // getEntries(): the list of entries. getContext(): { currentId, filter, key,
  // settings, saveAllWanted }. onChange(entry): after every status change.
  // checkText(entry, result): runs on the page once the worker is done.
  // onDone(entry, variant): after a conversion finished successfully.
  constructor({ getEntries, getContext, onChange, checkText, onDone }) {
    this.getEntries = getEntries;
    this.getContext = getContext;
    this.onChange = onChange;
    this.checkText = checkText;
    this.onDone = onDone;
  }

  get busy() {
    return this.#running !== null;
  }

  // The conversion in progress, or null: { entry, variant, key }.
  get running() {
    return this.#running;
  }

  // Starts the next conversion if the worker is free.
  run() {
    if (!this.#running) this.#startNext();
  }

  // The settings changed: a conversion made with the old ones is stopped and
  // started again (the scheduler picks it up with the new settings).
  settingsChanged() {
    const { key } = this.getContext();
    if (this.#running && this.#running.key !== key) this.#stop('restart');
    else this.run();
  }

  // The Cancel button: stop the running conversion and everything waiting.
  // They stay cancelled until "Convert again".
  cancelAll() {
    const context = this.getContext();
    for (let job = nextJob(this.getEntries(), context); job; job = nextJob(this.getEntries(), context)) {
      const state = job.entry.variants[job.variant];
      state.status = 'cancelled';
      state.blockedKey = context.key;
      this.onChange(job.entry);
    }
    if (this.#running) this.#stop('cancel');
  }

  // A file is being removed: stop its conversion if it is running.
  forget(entry) {
    if (this.#running?.entry === entry) this.#stop('remove');
  }

  async #startNext() {
    if (this.#running) return; // one conversion at a time
    const context = this.getContext();
    const job = nextJob(this.getEntries(), context);
    if (!job) return;
    const { entry, variant } = job;
    const state = entry.variants[variant];
    const running = { entry, variant, key: context.key, stop: null };
    this.#running = running;
    try {
      await this.#convert(running, state, { ...context.settings, preset: PRESET_FOR[variant] });
      this.onDone?.(entry, variant);
    } catch (error) {
      this.#recordFailure(running, state, error);
    } finally {
      clearTimeout(this.#cancelTimer);
      this.#running = null;
      this.onChange(entry);
      this.run();
    }
  }

  async #convert(running, state, settings) {
    const { entry } = running;
    state.error = null;
    state.progress = null;
    this.#setStatus(entry, state, 'reading');
    const input = new Uint8Array(await entry.file.arrayBuffer());
    if (running.stop) throw codedError('cancelled', 'Cancelled');

    this.#setStatus(entry, state, 'converting');
    const result = await this.#convertInWorker(input, settings, entry.id, (progress) => {
      state.progress = progress;
      this.onChange(entry);
    });
    if (running.stop) throw codedError('cancelled', 'Cancelled');

    this.#setStatus(entry, state, 'checking');
    await this.checkText(entry, result);
    if (running.stop) throw codedError('cancelled', 'Cancelled');

    // Only now does the new result replace the previous one.
    Object.assign(state, { status: 'done', key: running.key, blockedKey: null, bytes: result.bytes, report: result.report, progress: null });
  }

  // What a stopped or failed conversion leaves behind.
  #recordFailure(running, state, error) {
    state.progress = null;
    if (running.stop === 'restart' || running.stop === 'remove') {
      // Not the user's doing: the previous result (if any) stays, and the
      // scheduler starts again with the new settings.
      state.status = state.bytes ? 'done' : 'waiting';
      return;
    }
    if (running.stop === 'cancel' || error?.code === 'cancelled') {
      state.status = 'cancelled';
      state.blockedKey = running.key;
      return;
    }
    state.status = 'error';
    state.blockedKey = running.key;
    state.error = { code: error?.code ?? 'internal', message: error?.message ?? String(error) };
  }

  // Asks the worker to stop; terminates it if it doesn't within a few seconds.
  #stop(reason) {
    const running = this.#running;
    if (!running || running.stop) return;
    running.stop = reason;
    const pending = this.#pending;
    if (!pending) return; // reading or checking: the conversion notices `stop` itself
    this.#worker?.postMessage({ type: 'cancel', id: pending.id });
    clearTimeout(this.#cancelTimer);
    this.#cancelTimer = setTimeout(() => {
      if (this.#pending === pending) {
        this.#fail('cancelled', 'Cancelled');
        this.#worker?.terminate();
        this.#worker = null;
      }
    }, POLITE_CANCEL_MS);
  }

  #convertInWorker(bytes, settings, fileKey, onProgress) {
    return new Promise((resolve, reject) => {
      const id = ++this.#lastId;
      this.#pending = { id, resolve, reject, onProgress };
      const worker = this.#ensureWorker();
      worker.postMessage({ type: 'convert', id, bytes: bytes.buffer, settings, fileKey }, [bytes.buffer]);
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

  // Fails `pending` only if it is still the request in progress.
  #failIf(pending, code, message) {
    if (pending && this.#pending === pending) this.#fail(code, message);
  }

  #setStatus(entry, state, status) {
    state.status = status;
    this.onChange(entry);
  }
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
