// js/ui/format.js
//
// Small pure helpers for text the app shows: file sizes, output file names,
// status lines and notes. "Pure" means they only compute a result from their
// arguments (no page, no storage), so the Node tests can check them directly.

const VARIANT_NAMES = { bw: 'B&W', greyscale: 'Greyscale' };
const FILE_SUFFIX = { bw: 'BW', greyscale: 'Greyscale' };

// 1234567 -> "1.2 MB"
export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// "Lesson 3.pdf" -> "Lesson 3_BW.pdf" (or "Lesson 3_Greyscale.pdf")
export function outputName(name, variant = 'bw') {
  const base = name.replace(/\.pdf$/i, '') || 'document';
  return `${base}_${FILE_SUFFIX[variant] ?? 'BW'}.pdf`;
}

// Name for "Save all": bw-print-20261202-0915.zip (local time).
export function zipName(date = new Date()) {
  const two = (number) => String(number).padStart(2, '0');
  const day = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}`;
  return `bw-print-${day}-${two(date.getHours())}${two(date.getMinutes())}.zip`;
}

// Makes names unique inside a zip: ["a.pdf", "a.pdf"] -> ["a.pdf", "a (2).pdf"].
export function uniqueNames(names) {
  const seen = new Map();
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    if (count === 1) return name;
    const dot = name.lastIndexOf('.');
    return dot > 0 ? `${name.slice(0, dot)} (${count})${name.slice(dot)}` : `${name} (${count})`;
  });
}

function pages(count) {
  return `${count} page${count === 1 ? '' : 's'}`;
}

// One short line about a variant: what it is doing, or how it ended.
// `fresh` says whether its last result matches the current settings.
export function variantStatusText(state, variant, fresh) {
  const name = VARIANT_NAMES[variant] ?? '';
  switch (state.status) {
    case 'waiting':
      return state.bytes ? `${name}: out of date` : `${name}: waiting`;
    case 'reading':
      return `${name}: reading the file…`;
    case 'converting': {
      const { page, pageCount } = state.progress ?? {};
      const verb = state.bytes ? 'Updating' : 'Making';
      if (!pageCount) return `${verb} ${name}…`;
      return `${verb} ${name}: page ${Math.min(page + 1, pageCount)} of ${pageCount}`;
    }
    case 'checking':
      return `${name}: checking the text…`;
    case 'done':
      if (!fresh) return `${name}: out of date`;
      return checksFailed(state.report) ? `${name}: done, but some checks failed` : `${name}: done (${pages(state.report?.pageCount ?? 0)})`;
    case 'cancelled':
      return `${name}: cancelled`;
    case 'error':
      return errorText(state.error);
    default:
      return '';
  }
}

// True when any check in the report failed.
export function checksFailed(report) {
  if (!report) return false;
  const { structure, text, audit } = report.checks;
  return !structure.ok || !audit.ok || text.ok === false;
}

// The note under the preview about scanned pages, or null.
export function scanNote(report, variant) {
  const count = report?.scan?.pages ?? 0;
  if (count === 0) return null;
  const scanned = `${count} scanned page${count === 1 ? '' : 's'}`;
  return variant === 'bw' ? `${scanned} made crisp black and white` : `${scanned} in greyscale`;
}

// Plain-English messages for the engine's error codes.
export function errorText(error) {
  if (!error) return 'Something went wrong.';
  switch (error.code) {
    case 'encrypted':
      return 'This PDF is password-protected, so BW Print can’t change it. Open it and print it to a new PDF (Print → Save as PDF), then choose that file.';
    case 'invalid-pdf':
      return 'This file isn’t a PDF that BW Print can read.';
    case 'cancelled':
      return 'Cancelled';
    case 'cannot-start':
      return error.message; // already says what to do (see diagnose.js)
    default:
      return `Something went wrong inside the converter: ${error.message ?? 'unknown error'}`;
  }
}
