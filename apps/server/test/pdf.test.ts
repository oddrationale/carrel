/** What the server does for the PDF reader: which ebook Read opens, and how PDF.js is served. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Edition } from '@carrel/shared';
import { Hono } from 'hono';
import { afterAll, describe, expect, it } from 'vite-plus/test';
import { CSP, cspFor } from '../src/api/csp.js';
import { serveStaticDir } from '../src/api/static.js';
import { choosePreferred } from '../src/services/books.js';

const ebook = (id: string, format: string, more: object = {}) =>
  ({ id, kind: 'ebook', format, title: id, files: [{ id }], ...more }) as unknown as Edition;
const readAt = (updatedAt: string) => ({ progress: { updatedAt, fraction: 0.4 } });

describe('the ebook that Read opens', () => {
  it('is the EPUB when there is one, whatever the order', () => {
    expect(choosePreferred([ebook('scan', 'pdf'), ebook('book', 'epub')]).ebook).toBe('book');
    expect(choosePreferred([ebook('book', 'epub'), ebook('scan', 'pdf')]).ebook).toBe('book');
  });

  it('is the PDF when that is all there is to open', () => {
    expect(choosePreferred([ebook('old', 'mobi'), ebook('scan', 'pdf')]).ebook).toBe('scan');
    expect(choosePreferred([ebook('old', 'mobi')]).ebook).toBeUndefined();
  });

  it('is the one that is being read, or the one that was picked', () => {
    const scan = ebook('scan', 'pdf', readAt('2026-02-02T00:00:00Z'));
    const book = ebook('book', 'epub', readAt('2026-01-01T00:00:00Z'));
    expect(choosePreferred([book, scan]).ebook).toBe('scan');
    expect(choosePreferred([{ ...book, preferred: true } as Edition, scan]).ebook).toBe('book');
  });
});

describe('serving PDF.js', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'carrel-pdfjs-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const folder = 'pdfjs-1.2.3-1';
  mkdirSync(path.join(root, folder, 'cmaps'), { recursive: true });
  writeFileSync(path.join(root, folder, 'pdf.worker.mjs'), 'export {}');
  writeFileSync(path.join(root, folder, 'cmaps', 'H.bcmap'), 'x');
  writeFileSync(path.join(root, 'reader.js'), '1');
  const app = new Hono().get('/*', (c) =>
    serveStaticDir(c, root, c.req.path, {
      spa: false,
      indexNames: ['index.html'],
      label: 'reader',
    }),
  );

  it('keeps the files of one version for good, and names scripts as scripts', async () => {
    const worker = await app.request(`/${folder}/pdf.worker.mjs`);
    expect(worker.headers.get('content-type')).toContain('text/javascript');
    for (const file of ['pdf.worker.mjs', 'cmaps/H.bcmap'])
      expect((await app.request(`/${folder}/${file}`)).headers.get('cache-control')).toContain(
        'immutable',
      );
    expect((await app.request('/reader.js')).headers.get('cache-control')).not.toContain(
      'immutable',
    );
  });

  it('lets only the worker compile WebAssembly', () => {
    const worker = cspFor(`/reader/${folder}/pdf.worker.mjs`);
    expect(worker).toContain("'wasm-unsafe-eval'");
    expect(worker).toContain("default-src 'none'");
    expect(worker).not.toContain('unsafe-inline');
    expect(CSP).not.toContain('unsafe-eval');
    for (const other of [
      '/',
      '/reader/',
      '/reader/reader.js',
      `/reader/${folder}/qcms.wasm`,
      `/reader/${folder}/x/pdf.worker.mjs`,
      `/api/v1/files/x/reader/${folder}/pdf.worker.mjs`,
      '/connect/pdf.worker.mjs',
    ])
      expect(cspFor(other)).toBe(CSP);
  });
});
