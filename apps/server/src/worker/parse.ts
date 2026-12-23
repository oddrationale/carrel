/**
 * Reading ebooks, which can come from anywhere, in a process of its own: whatever a file does to the
 * parser, the server and the worker carry on. (A worker thread's memory limit doesn't cover buffers,
 * and running out of memory there can still end the whole process.) It starts for each book, one book
 * at a time, and is stopped when it uses too much memory or time or has too much to say.
 */
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { deserialize } from 'node:v8';
import type { EpubResult, ParagraphsDetail } from './epub.js';
import type { PdfMeta } from './pdf.js';
import { TooBigError, type ZipLimits } from './zip.js';

export { TooBigError };

const MB = 1024 * 1024;

export interface ParseLimits {
  /** Memory of the parser's process */
  memory: number;
  ms: number;
  /** What it may hand back: the text of the largest books is some tens of MB */
  result: number;
  /** Larger PDFs aren't read for their details, because all of the file has to be in memory */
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

function run(kind: ParseKind, file: string, limits: ParseLimits): Promise<ParseReply> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [
        ...(source ? ['--import', 'vite-plus/register'] : []),
        `--max-old-space-size=${Math.ceil(limits.memory / MB)}`,
        CHILD,
        kind,
        file,
        JSON.stringify(limits.zip ?? null),
      ],
      {
        encoding: 'buffer',
        maxBuffer: limits.result,
        timeout: limits.ms,
        killSignal: 'SIGKILL',
      },
      (e, stdout, stderr) => {
        clearInterval(watch);
        if (!e) {
          resolve(deserialize(stdout) as ParseReply);
          return;
        }
        // Stopped by one of the limits, or by the system when memory ran out.
        if (e.killed || e.signal || e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          reject(new TooBigError('Reading the file took too much memory or time.'));
        else reject(new Error(`The parser failed: ${stderr.toString('utf8').slice(-2000)}`));
      },
    );
    const watch = setInterval(() => {
      if (child.pid)
        void memoryOf(child.pid).then((n) => n > limits.memory && child.kill('SIGKILL'));
    }, 50);
  });
}

let last: Promise<unknown> = Promise.resolve();

/** Read an ebook. Throws TooBigError when it's past a limit, and another error when it can't be read. */
export async function parseFile<K extends ParseKind>(
  kind: K,
  file: string,
  limits: ParseLimits = PARSE_LIMITS,
): Promise<Results[K]> {
  if (kind === 'pdf' && (await stat(file)).size > limits.pdf)
    throw new TooBigError('The PDF is too big to read its details.');
  const turn = last.then(() => run(kind, file, limits));
  last = turn.catch(() => {});
  const reply = await turn;
  if ('error' in reply) throw reply.tooBig ? new TooBigError(reply.error) : new Error(reply.error);
  return reply.ok as Results[K];
}

/** Why an ebook wasn't added, for the person who added it. */
export const unreadable = (e: unknown, name: string) =>
  e instanceof TooBigError
    ? `“${name}” is too big for Carrel to open.`
    : `Carrel couldn’t read “${name}”.`;
