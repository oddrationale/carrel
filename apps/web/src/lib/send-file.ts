import { API_LEVEL_HEADER, sendFile as sendOver, type Sent, type Wire } from '@carrel/client';
import { api, ApiError } from './api';

/** A request that moves nothing for this long is dead. */
const STALLED_MS = 60_000;

export const sendFile = (file: File, onSent: (s: Sent) => void, signal: AbortSignal) =>
  sendOver(file, onSent, signal, overHttp);

/** Requests from this page. (fetch can't say how far it is, so files go by XMLHttpRequest.) */
export const overHttp: Wire<Blob> = {
  start: (file, key) => soon(api.startUpload({ name: file.name, sizeBytes: file.size, key })),
  progress: (id) => soon(api.uploadProgress(id)),
  // (Asking again while the server still reads a large file waits for the same answer.)
  finish: (id) => soon(api.finishUpload(id)),
  now: () => performance.now(),
  online: () => navigator.onLine,
  put: (to, body, moved, signal) =>
    new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      if ('whole' in to) x.open('POST', api.uploadUrl(to.whole));
      else x.open('PUT', api.uploadPieceUrl(to.id, to.at));
      x.withCredentials = true;
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      let last = Date.now();
      const stop = () => x.abort();
      const watch = setInterval(() => {
        if (Date.now() - last > STALLED_MS) stop();
      }, 5_000);
      signal.addEventListener('abort', stop);
      x.upload.onprogress = (e) => {
        last = Date.now();
        moved(e.loaded);
      };
      x.onloadend = () => {
        clearInterval(watch);
        signal.removeEventListener('abort', stop);
        let body: any;
        try {
          body = JSON.parse(x.responseText);
        } catch {
          /* not from Carrel */
        }
        // Without this header it is from something in between, and that is no answer. But a proxy knows its own limit.
        const carrel = x.getResponseHeader(API_LEVEL_HEADER) !== null;
        if (!carrel && x.status !== 413) return reject(new ApiError(0, 'network_error', ''));
        if (carrel && x.status >= 200 && x.status < 300 && body?.id) return resolve(body);
        const { code, message } = (carrel && body?.error) || {};
        reject(
          new ApiError(
            x.status,
            code ?? `http_${x.status}`,
            message ?? (x.status === 413 ? 'This file is too large for this server.' : ''),
          ),
        );
      };
      if (signal.aborted) return reject(new ApiError(0, 'network_error', ''));
      x.send(body);
    }),
  pause: (ms, signal) =>
    new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        removeEventListener('online', done);
        document.removeEventListener('visibilitychange', seen);
        signal.removeEventListener('abort', done);
        if (signal.aborted) reject(new ApiError(0, 'network_error', ''));
        else resolve();
      };
      // A phone that was locked is open again.
      const seen = () => document.visibilityState === 'visible' && done();
      const timer = setTimeout(done, ms);
      addEventListener('online', done);
      document.addEventListener('visibilitychange', seen);
      signal.addEventListener('abort', done);
      if (signal.aborted) done();
    }),
};

/** An answer, or a lost connection when it takes too long: fetch can wait forever on one that's gone. */
function soon<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    answer,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ApiError(0, 'network_error', '')), STALLED_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}
