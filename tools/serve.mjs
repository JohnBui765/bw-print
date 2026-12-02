// tools/serve.mjs
//
// A tiny static web server for development and the Playwright tests. It serves
// this folder at http://localhost:8080/bw-print/, the same sub-path GitHub
// Pages uses, so relative URLs and the service worker's scope behave exactly
// as they will in production. Like GitHub Pages, it sends
// "Cache-Control: max-age=600", so the tests also catch stale-cache bugs.
//
// Usage: node tools/serve.mjs [--port 8080]   (or PORT=8080 / HOST=0.0.0.0)

import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const basePath = '/bw-print/';
const port = Number(argument('--port') ?? process.env.PORT ?? 8080);
const host = process.env.HOST ?? 'localhost';

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream',
  '.icc': 'application/vnd.iccprofile',
  '.zip': 'application/zip',
};

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

// Turns a URL path into a file path inside `root`, or null if it would escape it.
function fileFor(urlPath) {
  const relative = decodeURIComponent(urlPath.slice(basePath.length));
  const file = normalize(join(root, relative));
  if (file !== root.replace(/[\\/]$/, '') && !file.startsWith(root)) return null;
  if (file.split(sep).includes('.git')) return null;
  return file;
}

function send(response, status, text) {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end(text);
}

const server = createServer((request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  if (url.pathname === '/' || url.pathname === '/bw-print') {
    response.writeHead(301, { Location: basePath });
    return response.end();
  }
  if (!url.pathname.startsWith(basePath)) return send(response, 404, 'Not found');

  let file = fileFor(url.pathname);
  if (!file) return send(response, 403, 'Forbidden');
  let stats;
  try {
    stats = statSync(file);
    if (stats.isDirectory()) {
      file = join(file, 'index.html');
      stats = statSync(file);
    }
  } catch {
    return send(response, 404, 'Not found');
  }

  response.writeHead(200, {
    'Content-Type': contentTypes[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': stats.size,
    'Cache-Control': 'max-age=600',
  });
  if (request.method === 'HEAD') return response.end();
  createReadStream(file).pipe(response);
});

server.listen(port, host, () => {
  console.log(`BW Print: http://${host}:${port}${basePath}`);
});
