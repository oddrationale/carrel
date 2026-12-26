/**
 * Reading ebooks, which can come from anywhere, in a process of its own: whatever a file does to the
 * parser, the server and the worker carry on. (A worker thread's memory limit doesn't cover buffers,
 * and running out of memory there can still end the whole process.) Each process reads one book and ends,
 * so nothing a file did to it reaches the next one, and it is stopped when it uses too much memory or
 * time or has too much to say. Books are read one at a time. Starting a process takes longer than reading
 * most books, so when one has ended the next is started, to wait for its book.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Socket } from 'node:net';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { deserialize } from 'node:v8';
import { inQuotes } from '../lib/names.js';
import type { EpubResult, ParagraphsDetail } from './epub.js';
import type { PdfCover } from './pdf-cover.js';
import type { PdfMeta } from './pdf.js';
import type { PdfText, PdfTextProblem } from './pdf-text.js';
import { TooBigError, type ZipLimits } from './zip.js';

export { TooBigError };

class PdfFileTooLarge extends TooBigError {}

const MB = 1024 * 1024;

export interface ParseLimits {
  /** Memory of the parser's process */
  memory: number;
  ms: number;
  /** What it may hand back: the text of the largest books is some tens of MB */
  result: number;
  /** Larger PDFs aren't read for their details or text, because all of the file has to be in memory */
  pdf: number;
  /** Of an EPUB; default ZIP_LIMITS */
  zip?: ZipLimits;
}

export const PARSE_LIMITS: ParseLimits = {
  memory: 1024 * MB,
  ms: 120_000,
  result: 128 * MB,
  pdf: 250 * MB,
};

interface Results {
  epub: EpubResult;
  structure: Map<string, ParagraphsDetail>;
  pdf: PdfMeta;
  pdfCover: PdfCover | undefined;
  pdfText: PdfText | { problem: PdfTextProblem };
}
export type ParseKind = keyof Results;
export type ParseReply = { ok: unknown } | { error: string; tooBig: boolean };

const source = import.meta.url.endsWith('.ts');
const CHILD = fileURLToPath(new URL(`./parse-child.${source ? 'ts' : 'js'}`, import.meta.url));

/** Memory a process uses now (Linux; elsewhere only the heap's own limit counts). */
async function memoryOf(pid: number): Promise<number> {
  const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '');
  return Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1] ?? 0) * 1024;
}

const TOO_MUCH = 'Reading the file took too much memory or time.';

/** The system stopped the process, as it does when memory runs out. (Not one of our own limits.) */
class StoppedBySystem extends TooBigError {}

function start(memoryMb: number, drawing = false): ChildProcessWithoutNullStreams {
  const args = [
    ...(source ? ['--import', 'vite-plus/register'] : []),
    ...(drawing ? ['--disable-wasm-trap-handler'] : []),
    `--max-old-space-size=${memoryMb}`,
    CHILD,
    ...(drawing ? ['--pdf-cover'] : []),
  ];
  // Linux also enforces an address-space limit between RSS samples when prlimit is available.
  const prlimit = drawing && process.platform === 'linux' && existsSync('/usr/bin/prlimit');
  const options = drawing
    ? { env: { ...process.env, MALLOC_ARENA_MAX: '2', RAYON_NUM_THREADS: '2' } }
    : undefined;
  const child = prlimit
    ? spawn(
        '/usr/bin/prlimit',
        ['--core=0', '--as=3221225472', '--', process.execPath, ...args],
        options,
      )
    : spawn(process.execPath, args, options);
  // (What goes wrong is seen when it's given a book. These are so that it doesn't end this process.)
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  return child;
}

/** Whether a process, and the pipes to it, keep this one from ending. */
function holds(child: ChildProcessWithoutNullStreams, on: boolean) {
  const how = on ? 'ref' : 'unref';
  child[how]();
  for (const pipe of [child.stdin, child.stdout, child.stderr]) (pipe as unknown as Socket)[how]();
}

/** How long a process waits for a book before it's ended: it takes some tens of MB. */
export const SPARE = { idleMs: 30_000 };

let spare: {
  child: ChildProcessWithoutNullStreams;
  memoryMb: number;
  idle: NodeJS.Timeout;
} | null = null;
let closed = false;

/** The process that is waiting for a book, if one is. */
export const waitingParser = (): number | undefined => spare?.child.pid;

function endSpare() {
  if (!spare) return;
  clearTimeout(spare.idle);
  spare.child.kill('SIGKILL');
  spare = null;
}

/** End the waiting process and start no more of them: the server or worker is shutting down. */
export function closeParser() {
  closed = true;
  endSpare();
}

function startSpare(memoryMb: number) {
  if (closed || spare) return;
  let child: ChildProcessWithoutNullStreams;
  try {
    child = start(memoryMb);
  } catch {
    return; // The next book starts its own, and says what's wrong.
  }
  holds(child, false);
  const idle = setTimeout(endSpare, SPARE.idleMs);
  idle.unref();
  spare = { child, memoryMb, idle };
}

/** The waiting process, unless it has ended or was started for other limits. Nobody else gets it. */
function takeSpare(memoryMb: number): ChildProcessWithoutNullStreams | null {
  if (!spare) return null;
  const { child } = spare;
  if (spare.memoryMb !== memoryMb || child.exitCode !== null || child.signalCode !== null) {
    endSpare();
    return null;
  }
  clearTimeout(spare.idle);
  spare = null;
  holds(child, true);
  return child;
}

/** Give a process its book, the only one it gets, and wait for what it found. */
function give(
  child: ChildProcessWithoutNullStreams,
  request: string,
  limits: ParseLimits,
): Promise<ParseReply> {
  return new Promise((resolve, reject) => {
    const found: Buffer[] = [];
    let size = 0;
    let said = '';
    let saidSize = 0;
    let over = false;
    const stop = () => {
      over = true;
      child.kill('SIGKILL');
    };
    child.stdout.on('data', (d: Buffer) => {
      if ((size += d.length) > limits.result) stop();
      else found.push(d);
    });
    child.stderr.on('data', (d: Buffer) => {
      if ((saidSize += d.length) > limits.result) stop();
      said = (said + d.toString('utf8')).slice(-2000);
    });
    const time = setTimeout(stop, limits.ms);
    const watch = setInterval(() => {
      if (child.pid) void memoryOf(child.pid).then((n) => n > limits.memory && stop());
    }, 50);
    const done = () => {
      clearTimeout(time);
      clearInterval(watch);
    };
    child.on('error', (e) => {
      done();
      child.kill('SIGKILL');
      reject(e);
    });
    child.on('close', (code, signal) => {
      done();
      if (over) return reject(new TooBigError(TOO_MUCH));
      if (signal === 'SIGKILL') return reject(new StoppedBySystem(TOO_MUCH));
      // (Running out of its own heap ends it with another signal.)
      if (signal) return reject(new TooBigError(TOO_MUCH));
      try {
        if (code !== 0) throw new Error(`The parser failed: ${said}`);
        resolve(deserialize(Buffer.concat(found)) as ParseReply);
      } catch (e) {
        reject(e as Error);
      }
    });
    child.stdin.end(request);
  });
}

async function run(kind: ParseKind, file: string, limits: ParseLimits): Promise<ParseReply> {
  const memoryMb = Math.ceil(limits.memory / MB);
  const request = JSON.stringify([kind, file, limits.zip ?? null]);
  if (kind === 'pdfCover') return give(start(memoryMb, true), request, limits);
  try {
    const waiting = takeSpare(memoryMb);
    if (waiting) {
      try {
        return await give(waiting, request, limits);
      } catch (e) {
        // The system stops a waiting process first when memory runs out, which may have happened just before
        // it got the book. That isn't held against the book, which gets a process started for it now.
        if (!(e instanceof StoppedBySystem)) throw e;
      }
    }
    return await give(start(memoryMb), request, limits);
  } finally {
    startSpare(memoryMb);
  }
}

let last: Promise<unknown> = Promise.resolve();

/** Read an ebook. Throws TooBigError when it's past a limit, and another error when it can't be read. */
export async function parseFile<K extends ParseKind>(
  kind: K,
  file: string,
  limits: ParseLimits = PARSE_LIMITS,
): Promise<Results[K]> {
  if (kind.startsWith('pdf') && (await stat(file)).size > limits.pdf)
    throw new PdfFileTooLarge('The PDF is too big to read.');
  const turn = last.then(() => run(kind, file, limits));
  last = turn.catch(() => {});
  const reply = await turn;
  if ('error' in reply) throw reply.tooBig ? new TooBigError(reply.error) : new Error(reply.error);
  return reply.ok as Results[K];
}

/** A missing thumbnail must never prevent a PDF from being added. */
export const PDF_COVER_LIMITS: ParseLimits = {
  memory: 384 * MB,
  ms: 5_000,
  result: 2 * MB,
  pdf: 100 * MB,
};

/** Undefined only for a file that can't supply a cover. Storage can retry a thrown read error. */
export async function readPdfCover(file: string): Promise<PdfCover | undefined> {
  try {
    return await parseFile('pdfCover', file, PDF_COVER_LIMITS);
  } catch (e) {
    if (e instanceof PdfFileTooLarge) return undefined;
    throw e;
  }
}

export async function tryPdfCover(file: string): Promise<PdfCover | undefined> {
  return readPdfCover(file).catch(() => undefined);
}

/** Why an ebook wasn't added, for the person who added it. */
export const unreadable = (e: unknown, name: string) =>
  e instanceof TooBigError
    ? `“${inQuotes(name)}” is too large to open.`
    : `Can’t read “${inQuotes(name)}”.`;
