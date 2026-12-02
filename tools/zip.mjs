// tools/zip.mjs
//
// Packs the working tree into release/bw-print-YYYYMMDD-HHMM.zip (local time),
// leaving out .git, node_modules, release, fixtures/private and the Playwright
// output folders. Every task ends with this zip (CLAUDE.md, ground rule 2).
//
// It refuses to run when precache-manifest.js is out of date, because a zip
// with a stale list would install an app that is broken offline.

import { zipSync } from 'fflate';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, checkPrecache } from './precache.mjs';

const LEFT_OUT = new Set(['.git', 'node_modules', 'release', 'fixtures/private', 'test-results', 'playwright-report']);

// Every file under `folder` (relative to ROOT), skipping the LEFT_OUT paths.
function collect(folder = '') {
  const found = [];
  for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (LEFT_OUT.has(path)) continue;
    if (entry.isDirectory()) found.push(...collect(path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

function timestamp(date = new Date()) {
  const two = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}`;
}

const precache = checkPrecache();
if (!precache.ok) {
  console.error('The precache list is out of date: run `npm run precache` first, then `npm test`.');
  process.exit(1);
}

// Inside the zip, everything sits in a bw-print/ folder.
const entries = {};
for (const path of collect()) {
  const time = statSync(join(ROOT, path)).mtime;
  entries[`bw-print/${path}`] = [readFileSync(join(ROOT, path)), { mtime: time }];
}

const zipped = zipSync(entries, { level: 6 });
mkdirSync(join(ROOT, 'release'), { recursive: true });
const name = `release/bw-print-${timestamp()}.zip`;
writeFileSync(join(ROOT, name), zipped);
console.log(`${name}: ${Object.keys(entries).length} files, ${(zipped.length / 1024 / 1024).toFixed(1)} MB`);
