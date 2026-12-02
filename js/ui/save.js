// js/ui/save.js
//
// Getting finished PDFs onto the computer: Save downloads one PDF, and
// Save all downloads one zip file (packed with fflate) holding every PDF.

import { uniqueNames, zipName } from './format.js';

let fflate = null;
let fflateMissing = false;

// Loads fflate ahead of time, so Save all is quick.
// If its file is missing on the server, zipping reports that instead of the
// page throwing an uncaught error.
export function preloadZip() {
  if (fflate || fflateMissing) return;
  import('../../vendor/fflate/fflate.esm.js')
    .then((module) => { fflate = module; })
    .catch(() => { fflateMissing = true; });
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
// only stores them (level 0), which is fast.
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
