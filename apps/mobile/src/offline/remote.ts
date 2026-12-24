import { ApiError, API_LEVEL_HEADER, type CarrelClient } from '@carrel/client';
import { DownloadTask, File } from 'expo-file-system';

import { fetchWithTimeout } from '../lib/url';
import type { Remote } from './downloads';
import { phoneDisk } from './phone-disk';

const ask = fetchWithTimeout(15_000);
/** Without a byte for this long, a download is tried again. */
const QUIET_MS = 20_000;

/** The server a person is signed in to, for their downloads. `headers` say who asks. */
export function remoteOf(
  client: CarrelClient,
  serverUrl: string,
  headers: () => Record<string, string>,
): Remote {
  const addressOf = (id: string) => `${serverUrl}/api/v1/files/${encodeURIComponent(id)}`;
  // (As it is, not packed: a part of the file has to fit the rest, and its size has to be known.)
  const plain = () => ({ ...headers(), 'Accept-Encoding': 'identity' });
  return {
    book: (id) => client.book(id),
    audio: (editionId) => client.audio(editionId),
    async file(id) {
      const res = await ask(addressOf(id), { method: 'HEAD', headers: plain() });
      // An answer to HEAD has no body to say who gave it. All of Carrel's have this header. The page of a hotel
      // has a size and an ETag as well.
      const carrel = res.headers.get(API_LEVEL_HEADER) !== null;
      if (!res.ok) {
        if (carrel && res.status === 401) {
          // Asking anything through the client ends the session.
          void client.me().catch(() => {});
          throw new ApiError(401, 'unauthorized', 'Sign in again.');
        }
        if (carrel && res.status === 404) throw new ApiError(404, 'not_found', 'File not found.');
        throw new Error(`The server answered ${res.status}.`);
      }
      const tag = res.headers.get('ETag')?.replace(/^W\//, '').replaceAll('"', '');
      const isPage = /^text\/html/i.test(res.headers.get('Content-Type') ?? '');
      if (!carrel || !tag || isPage) throw new Error('This isn’t Carrel’s answer.');
      const length = res.headers.get('Content-Length');
      return { tag, size: length ? Number(length) : null };
    },
    async download({ id, to, from, tag, onProgress, signal }) {
      const file = new File(phoneDisk.uri(to));
      file.parentDirectory.create({ intermediates: true, idempotent: true });
      // The phone itself waits a minute before it sees that a connection is dead.
      const stop = new AbortController();
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const alive = () => {
        clearTimeout(quiet);
        quiet = setTimeout(() => stop.abort(), QUIET_MS);
      };
      const cancel = () => stop.abort();
      signal.addEventListener('abort', cancel, { once: true });
      // (When it is stopped between two pieces, the native side never answers.)
      const stopped = new Promise<never>((_, reject) => {
        stop.signal.addEventListener('abort', () => reject(new Error('Stopped.')), { once: true });
      });
      const options = {
        // (If it is another version by now the server sends all of it, and that replaces what is there.)
        headers: { ...plain(), ...(from ? { 'If-Range': `"${tag}"` } : {}) },
        onProgress: () => {
          alive();
          onProgress();
        },
        signal: stop.signal,
      };
      const url = addressOf(id);
      const task = from
        ? DownloadTask.fromSavable(
            { url, fileUri: file.uri, isDirectory: false, resumeData: String(from) },
            options,
          )
        : new DownloadTask(url, file, options);
      alive();
      try {
        await Promise.race([from ? task.resumeAsync() : task.downloadAsync(), stopped]);
      } finally {
        clearTimeout(quiet);
        signal.removeEventListener('abort', cancel);
      }
    },
    async cover(url, to) {
      const address = /^https?:\/\//.test(url) ? url : `${serverUrl}${url}`;
      const res = await ask(address, { headers: headers() });
      const carrel = res.headers.get(API_LEVEL_HEADER) !== null;
      if (!res.ok || !carrel || !res.headers.get('Content-Type')?.startsWith('image/'))
        throw new Error('No cover.');
      const image = new Uint8Array(await res.arrayBuffer());
      const file = new File(phoneDisk.uri(to));
      file.parentDirectory.create({ intermediates: true, idempotent: true });
      await file.write(image);
    },
  };
}
