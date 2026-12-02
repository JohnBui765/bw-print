// js/ui/save.js
//
// Getting finished PDFs off the device or onto paper.
// - iPhone: the share sheet (navigator.share), which offers Save to Files and
//   Print. Safari only opens it straight from a tap, so these functions never
//   wait for anything before calling share(): the bytes are already in memory
//   and the File is made on the spot.
// - Laptop: an ordinary download.
// "All as .zip" packs several PDFs into one zip file with fflate.

import { uniqueNames, zipName } from './format.js';

let fflate = null;
let fflateMissing = false;

// Loads fflate ahead of time, so zipping can happen inside the tap itself.
// If its file is missing on the server, zipping reports that instead of the
// page throwing an uncaught error.
export function preloadZip() {
  if (fflate || fflateMissing) return;
  import('../../vendor/fflate/fflate.esm.js')
    .then((module) => { fflate = module; })
    .catch(() => { fflateMissing = true; });
}

// True when this browser can share files of this type (Safari on iPhone
// can; most desktop browsers can't).
export function canShareType(type, name) {
  try {
    const sample = new File([new Uint8Array(1)], name, { type });
    return Boolean(navigator.canShare?.({ files: [sample] }));
  } catch {
    return false;
  }
}

// Opens the share sheet with one file. Must be called directly from a tap.
export function shareBytes(bytes, name, type) {
  const file = new File([bytes], name, { type });
  navigator.share({ files: [file] }).catch((error) => {
    if (error?.name !== 'AbortError') downloadBytes(bytes, name, type);
  });
}

// Starts a normal download of the bytes.
export function downloadBytes(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // Give the browser time to start the download before releasing the memory.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Packs [{ name, bytes }] into a zip. PDFs are already compressed, so the zip
// only stores them (level 0), which is fast even on a phone.
export function zipFiles(files) {
  if (fflateMissing) throw new Error('The zip tool could not be loaded (vendor/fflate is missing on the server).');
  if (!fflate) throw new Error('The zip tool is still loading. Try again in a moment.');
  const names = uniqueNames(files.map((file) => file.name));
  const entries = {};
  files.forEach((file, index) => {
    entries[names[index]] = [file.bytes, { level: 0 }];
  });
  return { name: zipName(), bytes: fflate.zipSync(entries) };
}
