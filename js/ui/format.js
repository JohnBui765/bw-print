// js/ui/format.js
//
// Small pure helpers for text the app shows: file sizes, output file names
// and status lines. "Pure" means they only compute a result from their
// arguments (no page, no storage), so the Node tests can check them directly.

// 1234567 -> "1.2 MB"
export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// "Lesson 3.pdf" -> "Lesson 3_BW.pdf"
export function outputName(name) {
  const base = name.replace(/\.pdf$/i, '') || 'document';
  return `${base}_BW.pdf`;
}

// Name for "All as .zip": bw-print-20261202-0915.zip (local time).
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

// What the file list says about a file, from its status.
export function statusText(entry) {
  switch (entry.status) {
    case 'waiting':
      return 'Waiting';
    case 'reading':
      return 'Reading the file…';
    case 'converting': {
      const { page, pageCount } = entry.progress ?? {};
      if (!pageCount) return 'Converting…';
      return `Converting page ${Math.min(page + 1, pageCount)} of ${pageCount}`;
    }
    case 'checking':
      return 'Checking the text…';
    case 'done':
      return entry.report ? doneText(entry.report) : 'Done';
    case 'cancelled':
      return 'Cancelled';
    case 'error':
      return errorText(entry.error);
    default:
      return '';
  }
}

function doneText(report) {
  const pages = `${report.pageCount} page${report.pageCount === 1 ? '' : 's'}`;
  const problems = !report.checks.audit.ok || report.checks.text.ok === false || !report.checks.structure.ok;
  return problems ? `Done (${pages}), but some checks failed: see the report` : `Done (${pages})`;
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
