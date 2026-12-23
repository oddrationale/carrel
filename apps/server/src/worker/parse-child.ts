/** The process parse.ts starts: read one ebook, write what was found to stdout, and end. */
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

const [kind, file, zip] = process.argv.slice(2) as [ParseKind, string, string];

async function read(): Promise<unknown> {
  if (kind === 'pdf') return (await import('./pdf.js')).parsePdf(file);
  const { parseEpub, epubStructure } = await import('./epub.js');
  const limits = (JSON.parse(zip) as ZipLimits | null) ?? undefined;
  return kind === 'epub' ? parseEpub(file, limits) : epubStructure(file, limits);
}

let reply: ParseReply;
try {
  reply = { ok: await read() };
} catch (e) {
  reply = { error: String(e), tooBig: e instanceof TooBigError };
}
process.stdout.write(serialize(reply));
