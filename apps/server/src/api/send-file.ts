import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { Context } from 'hono';
import type { Bucket } from '../lib/s3.js';
import { whileSignedIn } from './common.js';

export interface SendFileOptions {
  mime: string;
  etag?: string;
  cacheControl?: string;
  downloadName?: string;
}

/** Parse a single "bytes=" range. Returns null when absent/unsupported, 'invalid' when unsatisfiable. */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null; // multi-range or junk: serve the whole file
  const [, a, b] = m;
  let start: number;
  let end: number;
  if (a === '' && b === '') return 'invalid';
  if (a === '') {
    const suffix = Number(b);
    if (suffix === 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === '' ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

/** Whether an If-None-Match header names this tag: whoever asks has what they would get. */
export function hasTag(ifNoneMatch: string | undefined, etag: string): boolean {
  const plain = (t: string) => t.trim().replace(/^W\//, '');
  return !!ifNoneMatch?.split(',').some((t) => t.trim() === '*' || plain(t) === plain(etag));
}

function toWeb(stream: NodeJS.ReadableStream): ReadableStream {
  return Readable.toWeb(stream as Readable) as unknown as ReadableStream;
}

/** Stream a file on disk with Range (206), ETag/If-None-Match (304) and HEAD support. */
export async function sendFile(
  c: Context,
  absPath: string,
  opts: SendFileOptions,
): Promise<Response> {
  let st;
  try {
    st = await stat(absPath);
  } catch {
    return c.json({ error: { code: 'not_found', message: 'File not found.' } }, 404);
  }
  if (!st.isFile())
    return c.json({ error: { code: 'not_found', message: 'File not found.' } }, 404);
  const etag = opts.etag ?? `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  return send(c, { size: st.size, etag, modified: st.mtime }, opts, (range) =>
    toWeb(createReadStream(absPath, range ?? {})),
  );
}

/** The same for an object in the library bucket: the bytes pass through this server. */
export async function sendObject(
  c: Context,
  bucket: Bucket,
  key: string,
  opts: SendFileOptions & { etag: string; size: number },
): Promise<Response> {
  return send(
    c,
    { size: opts.size, etag: opts.etag },
    opts,
    async (range) => (await bucket.get(key, range, c.req.raw.signal)).body!,
  );
}

async function send(
  c: Context,
  file: { size: number; etag: string; modified?: Date },
  opts: SendFileOptions,
  open: (range?: { start: number; end: number }) => ReadableStream | Promise<ReadableStream>,
): Promise<Response> {
  const { size, etag } = file;
  const headers: Record<string, string> = {
    'Content-Type': opts.mime,
    'Accept-Ranges': 'bytes',
    ETag: etag,
    ...(file.modified ? { 'Last-Modified': file.modified.toUTCString() } : {}),
    'Cache-Control': opts.cacheControl ?? 'private, max-age=0, must-revalidate',
  };
  if (opts.downloadName) {
    headers['Content-Disposition'] =
      `inline; filename*=UTF-8''${encodeURIComponent(opts.downloadName)}`;
  }

  if (hasTag(c.req.header('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers });
  }

  const isHead = c.req.method === 'HEAD';
  let rangeHeader = c.req.header('range');
  const ifRange = c.req.header('if-range');
  if (rangeHeader && ifRange && ifRange !== etag && ifRange !== headers['Last-Modified'])
    rangeHeader = undefined;
  const range = parseRange(rangeHeader, size);
  if (range === 'invalid') {
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'Content-Range': `bytes */${size}` },
    });
  }
  if (range) {
    const len = range.end - range.start + 1;
    const h = {
      ...headers,
      'Content-Length': String(len),
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
    };
    if (isHead) return new Response(null, { status: 206, headers: h });
    return new Response(whileSignedIn(c, await open(range)), { status: 206, headers: h });
  }
  const h = { ...headers, 'Content-Length': String(size) };
  if (isHead) return new Response(null, { status: 200, headers: h });
  return new Response(whileSignedIn(c, await open()), { status: 200, headers: h });
}
