// tools/vendor.mjs
//
// Copies the pinned library builds from node_modules/ into vendor/, so the app
// never needs the network: GitHub Pages serves these files, and the service
// worker precaches them. It also writes vendor/VERSIONS.md, which records what
// was copied. Run it with `npm run vendor` after changing a version in
// package.json, then commit the result.

import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modules = join(root, 'node_modules');
const vendor = join(root, 'vendor');

// Each entry: the npm package, its licence, and the files to copy as
// [from (inside the package), to (inside vendor/)].
const libraries = [
  {
    name: 'pdfjs-dist',
    licence: 'Apache-2.0',
    use: 'Previews, text extraction and (later) the raster fallback. Legacy build for older Safari.',
    files: [
      ['legacy/build/pdf.min.mjs', 'pdfjs/pdf.min.mjs'],
      ['legacy/build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.min.mjs'],
      // Pure-JavaScript JPEG and JBIG2/CCITT decoders: the engine uses them to
      // read the pixels of scanned and photographed pages (in the worker and in Node).
      ['legacy/image_decoders/pdf.image_decoders.min.mjs', 'pdfjs/pdf.image_decoders.min.mjs'],
      ['cmaps', 'pdfjs/cmaps'],
      ['standard_fonts', 'pdfjs/standard_fonts'],
      ['iccs', 'pdfjs/iccs'],
      ['LICENSE', 'pdfjs/LICENSE'],
      // WebAssembly decoders for JPEG 2000 (openjpeg), JBIG2 and ICC colour (qcms),
      // with pdf.js's plain-JavaScript fallbacks. QuickJS (form scripting) is left out.
      ...wasmFiles(),
    ],
  },
  {
    name: 'pdf-lib',
    licence: 'MIT',
    use: 'Reading and writing PDF objects and streams (the engine).',
    files: [
      ['dist/pdf-lib.esm.min.js', 'pdf-lib/pdf-lib.esm.min.js'],
      ['LICENSE.md', 'pdf-lib/LICENSE.md'],
    ],
  },
  {
    name: 'fflate',
    licence: 'MIT',
    use: 'Zip output ("All as .zip") and the release zip.',
    files: [
      ['esm/browser.js', 'fflate/fflate.esm.js'],
      ['LICENSE', 'fflate/LICENSE'],
    ],
  },
];

function wasmFiles() {
  const folder = join(modules, 'pdfjs-dist', 'wasm');
  return readdirSync(folder)
    .filter((file) => !file.toLowerCase().includes('quickjs'))
    .map((file) => [`wasm/${file}`, `pdfjs/wasm/${file}`]);
}

function packageVersion(name) {
  const json = JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8'));
  return json.version;
}

rmSync(vendor, { recursive: true, force: true });
mkdirSync(vendor, { recursive: true });

const rows = [];
for (const library of libraries) {
  for (const [from, to] of library.files) {
    const target = join(vendor, to);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(modules, library.name, from), target, { recursive: true });
  }
  rows.push(`| ${library.name} | ${packageVersion(library.name)} | ${library.licence} | ${library.use} |`);
}

const notes = `# Vendored libraries

Written by \`npm run vendor\` (tools/vendor.mjs). Do not edit by hand.

| Package | Version | Licence | Used for |
|---|---|---|---|
${rows.join('\n')}
`;
writeFileSync(join(vendor, 'VERSIONS.md'), notes);
console.log(notes);
