/**
 * The process parse.ts starts: load the parser, wait to be told of one ebook on stdin, write what was
 * found to stdout, and end. It can be started before there is an ebook.
 */
import { writeFileSync } from 'node:fs';
import { serialize } from 'node:v8';
import type { ParseKind, ParseReply } from './parse.js';
import { TooBigError, type ZipLimits } from './zip.js';

// If the machine runs out of memory, Linux should stop this process and not the database.
try {
  writeFileSync('/proc/self/oom_score_adj', '1000');
} catch {
  /* not Linux */
}
// Ctrl+C is for the server, which then decides; dying here would look like the book's fault.
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => {});
// Only the answer goes to stdout.
console.log = console.error;

// Most ebooks are EPUBs, so that parser is loaded while waiting.
const epub = process.argv[2] === '--pdf-cover' ? null : await import('./epub.js');

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
const request = Buffer.concat(chunks).toString('utf8');

async function read(): Promise<unknown> {
  const [kind, file, zip] = JSON.parse(request) as [ParseKind, string, ZipLimits | null];
  if (kind === 'pdf') return (await import('./pdf.js')).parsePdf(file);
  if (kind === 'pdfCover') return (await import('./pdf-cover.js')).drawPdfCover(file);
  if (kind === 'pdfText') return (await import('./pdf-text.js')).parsePdfText(file);
  const { parseEpub, epubStructure } = epub ?? (await import('./epub.js'));
  const limits = zip ?? undefined;
  return kind === 'epub' ? parseEpub(file, limits) : epubStructure(file, limits);
}

// (Nothing to read: whoever started this ended, or had no book for it.)
if (request) {
  let reply: ParseReply;
  try {
    reply = { ok: await read() };
  } catch (e) {
    reply = { error: String(e), tooBig: e instanceof TooBigError };
  }
  process.stdout.write(serialize(reply));
}
