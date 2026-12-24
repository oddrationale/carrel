import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Context } from 'hono';
import { sendFile } from './send-file.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.xhtml': 'application/xhtml+xml',
};

export function mimeFor(p: string): string {
  return MIME[path.extname(p).toLowerCase()] ?? 'application/octet-stream';
}

function safeJoin(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const abs = path.resolve(root, '.' + path.posix.normalize('/' + decoded));
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  return abs;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function cacheFor(rel: string): string {
  if (/\.html?$/.test(rel)) return 'no-cache';
  if (
    /(^|\/)assets\//.test(rel) ||
    // PDF.js, in a folder with its version (packages/reader/src/pdf/assets.ts).
    /^pdfjs-[^/]+\//.test(rel) ||
    /[.-][0-9a-zA-Z_-]{8,}\.(js|css|woff2?|png|svg|jpg|webp)$/.test(rel)
  ) {
    return 'public, max-age=31536000, immutable';
  }
  return 'public, max-age=3600';
}

const NOT_BUILT = (
  what: string,
) => `<!doctype html><html><head><meta charset="utf-8"><title>Carrel</title></head>
<body style="font-family:system-ui;margin:3rem;max-width:40rem;color:#1d1d1b">
<h1>Carrel</h1><p>The server is running, but the ${what} has not been built yet.</p>
<p>API: <a href="/api/openapi.json">/api/openapi.json</a></p></body></html>`;

/** Serve a static directory (missing dirs are fine). SPA mode falls back to index.html. */
export async function serveStaticDir(
  c: Context,
  root: string,
  relPath: string,
  opts: { spa: boolean; indexNames: string[]; label: string },
): Promise<Response> {
  if (!existsSync(root)) return c.html(NOT_BUILT(opts.label), opts.spa ? 200 : 404);
  const absRoot = path.resolve(root);
  let target = safeJoin(absRoot, relPath || '/');
  if (target && !isFile(target)) {
    // directory -> index
    const idx = opts.indexNames.map((n) => path.join(target!, n)).find(isFile);
    target = idx ?? null;
  }
  if (!target && opts.spa && !path.extname(relPath)) {
    target = opts.indexNames.map((n) => path.join(absRoot, n)).find(isFile) ?? null;
  }
  if (!target) {
    if (opts.spa && !path.extname(relPath)) return c.html(NOT_BUILT(opts.label));
    return c.text('Not found', 404);
  }
  const rel = path.relative(absRoot, target);
  return sendFile(c, target, { mime: mimeFor(target), cacheControl: cacheFor(rel) });
}
