/**
 * Sending one file so that it arrives whole over any connection: in pieces, each a request of about ten seconds, so
 * no time limit of the server or a proxy matters. After a lost connection, a locked phone or a server that restarts,
 * it asks how far the server got and goes on from there.
 */
import type { UploadProgress } from '@carrel/shared';
import { ApiError } from './index.js';

const KB = 1024;
const MB = 1024 * KB;
const LEAST = 256 * KB;
/** (Proxies and CDNs often refuse a request over 100 MB.) */
const MOST = 64 * MB;
const PIECE_MS = 10_000;
/** Up to here a file goes in one request, when the connection is fast enough. */
const WHOLE = 8 * MB;
/** After each failure in a row, before trying again. Any progress starts it over. */
const WAITS = [1, 3, 5, 10, 20, 30, 60, 60, 60, 60, 60, 60].map((s) => s * 1000);

/** A file on this device, as a browser has it. Its pieces are only read when they are sent. */
export interface FileToSend<P extends Piece = Piece> {
  readonly name: string;
  readonly size: number;
  readonly lastModified: number;
  slice(from: number, to: number): P;
}
export interface Piece {
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The server, as far as sending a file goes. Tests bring their own. */
export interface Wire<P extends Piece> {
  start(file: FileToSend<P>, key: string): Promise<UploadProgress>;
  progress(id: string): Promise<UploadProgress>;
  finish(id: string): Promise<{ id: string }>;
  /** Send bytes; `moved` hears how many have left. */
  put(
    to: Target,
    body: P,
    moved: (n: number) => void,
    signal: AbortSignal,
  ): Promise<Partial<UploadProgress>>;
  now(): number;
  /** Wait, or less when there's a sign that the connection is back. */
  pause(ms: number, signal: AbortSignal): Promise<void>;
  online(): boolean;
}
export type Target = { whole: string } | { id: string; at: number };

export interface Sent {
  /** Bytes, of this file */
  bytes: number;
  /** The connection is gone, and it's waiting to go on */
  waiting: boolean;
}

/** How much goes in one piece: what takes ten seconds, as far as the last ones tell. Kept from file to file. */
export const pace = { bytes: MB, most: MOST };

function learn(moved: number, ms: number, failed: boolean) {
  // (The end of a file is quick, and says little.)
  if (!failed && moved < pace.bytes && ms < PIECE_MS) return;
  const tenSeconds = (moved / Math.max(ms, 1)) * PIECE_MS;
  const limit = failed ? pace.bytes / 2 : pace.bytes * 4;
  pace.bytes = Math.round(Math.max(LEAST, Math.min(tenSeconds, limit, pace.most)));
}

/** Whether the same request can go better in a while. */
function passes(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  // Too large for what is in front of Carrel, such as a proxy.
  if (e.code === 'http_413' && pace.most > LEAST) {
    pace.most = Math.max(LEAST, Math.min(pace.bytes, pace.most) / 4);
    pace.bytes = Math.min(pace.bytes, pace.most);
    return true;
  }
  return (
    [0, 408, 425].includes(e.status) ||
    ['wrong_offset', 'not_complete', 'upload_failed'].includes(e.code) ||
    (e.status >= 500 && e.code !== 'disk_full')
  );
}

/** Only this very file has it: its name, size and time, and its first and last bytes (FNV-1a). */
export async function keyOf(file: FileToSend): Promise<string> {
  const ends = [file.slice(0, 64 * KB), file.slice(Math.max(0, file.size - 64 * KB), file.size)];
  let h = 0xcbf29ce484222325n;
  const add = (bytes: Uint8Array) => {
    for (const b of bytes) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
  };
  add(new TextEncoder().encode(file.name));
  for (const end of ends) add(new Uint8Array(await end.arrayBuffer()));
  return `${file.size}-${file.lastModified}-${h.toString(16)}`;
}

const gone = () =>
  new ApiError(400, 'file_gone', 'This file was moved or changed. Choose it again.');

/** Send a file, and give its upload id. It fails when `signal` says so, and when trying again is no use. */
export async function sendFile<P extends Piece>(
  file: FileToSend<P>,
  onSent: (s: Sent) => void,
  signal: AbortSignal,
  wire: Wire<P>,
): Promise<string> {
  let id: string | undefined;
  let at = 0;
  /** The furthest the server has been, to tell trouble from progress */
  let best = 0;
  let failures = 0;
  const put = async (to: Target, body: P) => {
    const from = wire.now();
    const start = 'at' in to ? to.at : 0;
    let moved = 0;
    try {
      const answer = await wire.put(
        to,
        body,
        (n) => {
          moved = n;
          onSent({ bytes: start + n, waiting: false });
        },
        signal,
      );
      learn(body.size, wire.now() - from, false);
      return answer;
    } catch (e) {
      if (!signal.aborted) learn(moved, wire.now() - from, true);
      throw e;
    }
  };
  const reached = (u: UploadProgress) => {
    id = u.id;
    at = u.receivedBytes;
    if (at > best) failures = 0;
    best = Math.max(best, at);
    onSent({ bytes: at, waiting: false });
  };
  for (;;) {
    try {
      // A small file needs none of this.
      if (!id && file.size <= Math.min(WHOLE, pace.bytes))
        return (await put({ whole: file.name }, file.slice(0, file.size))).id!;
      if (id) reached(await wire.progress(id));
      else {
        const key = await keyOf(file).catch(() => {
          throw gone();
        });
        reached(await wire.start(file, key));
      }
      while (at < file.size)
        reached(
          (await put(
            { id: id!, at },
            file.slice(at, Math.min(file.size, at + pace.bytes)),
          )) as UploadProgress,
        );
      return (await wire.finish(id!)).id;
    } catch (e) {
      if (signal.aborted) throw e;
      if (id && e instanceof ApiError && e.code === 'not_found') {
        // It waited too long, and was cleared.
        id = undefined;
        at = best = 0;
      } else if (!passes(e)) throw e;
      // A file that can't be read any more looks like a lost connection.
      await file
        .slice(at, at + 1)
        .arrayBuffer()
        .catch(() => {
          throw gone();
        });
      if (failures >= WAITS.length) throw e;
      if (!(e instanceof ApiError && e.code === 'wrong_offset'))
        onSent({ bytes: at, waiting: true });
      await wire.pause(WAITS[failures]!, signal);
      // (Offline, there's nothing to give up on.)
      if (wire.online()) failures++;
    }
  }
}
