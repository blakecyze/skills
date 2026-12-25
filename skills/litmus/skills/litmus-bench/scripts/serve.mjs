// Serves a build folder on localhost with gzip, so a local build is weighed the way a real host would send it.

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const TYPES = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', map: 'application/json', svg: 'image/svg+xml', txt: 'text/plain',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm', mp4: 'video/mp4', webm: 'video/webm' };

export async function serve(target) {
  const path = realpathSync(resolve(target)), folder = statSync(path).isDirectory();
  const root = folder ? path : dirname(path), cache = new Map();
  if (folder && !existsSync(join(root, 'index.html'))) return null;
  const server = createServer((request, response) => {
    let file;
    try { file = join(root, decodeURIComponent(new URL(request.url, 'http://x').pathname)); } catch { return response.writeHead(400).end(); }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!file.startsWith(root + sep) || !existsSync(file)) return response.writeHead(404).end();
    const ext = extname(file).slice(1).toLowerCase(), text = /^(html|m?js|css|json|map|svg|txt|ttf|otf|wasm)$/.test(ext);
    if (!cache.has(file)) { const raw = readFileSync(file); cache.set(file, text ? gzipSync(raw) : raw); }
    response.writeHead(200, { 'content-type': `${TYPES[ext] ?? 'application/octet-stream'}${/^(html|m?js|css|json)$/.test(ext) ? '; charset=utf-8' : ''}`, 'cache-control': 'no-store', ...(text ? { 'content-encoding': 'gzip' } : {}) });
    response.end(cache.get(file));
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}/${folder ? '' : encodeURIComponent(basename(path))}`, close: () => { server.closeAllConnections(); server.close(); } };
}
