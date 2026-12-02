// js/ui/diagnose.js
//
// When the converter's Web Worker cannot start, the browser does not say why.
// The usual reason is a file missing on the web server, for example an upload
// that left out the vendor/ folder (GitHub's web uploader takes at most 100
// files at a time). This module asks the server for every file the app should
// have, using the list in precache-manifest.js, and says which are missing.

const MANIFEST = 'precache-manifest.js';

// The app's file paths, read from the generated precache-manifest.js.
export function filesFromManifest(text) {
  const start = text.indexOf('files:');
  if (start === -1) return [];
  return [...text.slice(start).matchAll(/'([^']+)'/g)]
    .map((match) => match[1])
    .filter((path) => path !== './');
}

// Returns the paths the server does not have. A path that can't be checked
// at all (for example, offline) is not counted as missing.
export async function findMissingFiles(paths, baseUrl, fetchFile = fetch) {
  const results = await Promise.all(paths.map(async (path) => {
    try {
      const response = await fetchFile(new URL(path, baseUrl).href, { method: 'HEAD', cache: 'no-store' });
      return response.ok ? null : path;
    } catch {
      return null;
    }
  }));
  return results.filter((path) => path !== null);
}

// The top-level folders the missing files are in, e.g. "vendor/" or "js/ and vendor/".
function foldersOf(paths) {
  const folders = [...new Set(paths.map((path) => (path.includes('/') ? `${path.split('/')[0]}/` : path)))];
  return folders.length > 1 ? `${folders.slice(0, -1).join(', ')} and ${folders.at(-1)}` : folders[0];
}

// The message shown when the converter cannot start: names the missing
// files if there are any, otherwise suggests a reload.
export async function explainStartFailure(baseUrl, fetchFile = fetch) {
  let paths = [];
  try {
    const response = await fetchFile(new URL(MANIFEST, baseUrl).href, { cache: 'no-store' });
    paths = response.ok ? filesFromManifest(await response.text()) : [MANIFEST];
  } catch {
    // Offline: nothing can be checked.
  }
  const missing = paths.length > 0 ? await findMissingFiles(paths, baseUrl, fetchFile) : [];
  if (missing.length === 0) {
    return 'The converter could not start. Reload the page and try again.';
  }
  const count = missing.length === 1 ? 'An app file is' : `${missing.length} app files are`;
  return `${count} missing on the web server, in ${foldersOf(missing)} (for example ${missing[0]}). `
    + 'Upload the whole app folder again. GitHub’s web uploader takes at most 100 files at a time, '
    + 'so a big folder such as vendor/ can be left out.';
}
