/**
 * Minimal Server-Sent Events client on XMLHttpRequest (React Native has no EventSource, but its XHR
 * delivers the response text incrementally while the request is open). Reconnects with backoff, and
 * reopens the stream now and then so responseText doesn't grow without bound.
 */
export interface EventStream {
  close(): void;
}

const MAX_TEXT = 512 * 1024;
/** The server says something every 25 seconds. A phone that loses its network isn't told that the stream is dead. */
const SILENT_MS = 40_000;

export function openEventStream(
  url: string,
  onEvent: (type: string, data: string) => void,
  opts: {
    onOpen?: () => void;
    /** It ended, or couldn't be opened (`wasOpen`): until it opens again, what happens is missed. */
    onLost?: (wasOpen: boolean) => void;
    /** The sign-in it was opened with doesn't work (any more). */
    onRefused?: () => void;
    headers?: Record<string, string>;
  } = {},
): EventStream {
  let xhr: XMLHttpRequest | null = null;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let delay = 2000;
  let silence: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    if (closed) return;
    const x = new XMLHttpRequest();
    xhr = x;
    let seen = 0;
    let buf = '';
    let opened = false;
    x.open('GET', url, true);
    x.setRequestHeader('Accept', 'text/event-stream');
    x.setRequestHeader('Cache-Control', 'no-cache');
    for (const [k, v] of Object.entries(opts.headers ?? {})) x.setRequestHeader(k, v);
    const heard = () => {
      clearTimeout(silence);
      silence = setTimeout(() => {
        if (x !== xhr) return;
        schedule(0);
        x.abort();
        opts.onLost?.(true);
      }, SILENT_MS);
    };
    const read = () => {
      const text = x.responseText ?? '';
      if (text.length <= seen) return;
      buf += text.slice(seen);
      seen = text.length;
      // Events are separated by a blank line.
      let idx: number;
      while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
        let type = 'message';
        const data: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (!line || line.startsWith(':')) continue;
          const c = line.indexOf(':');
          const field = c < 0 ? line : line.slice(0, c);
          const value = c < 0 ? '' : line.slice(c + 1).replace(/^ /, '');
          if (field === 'event') type = value;
          else if (field === 'data') data.push(value);
        }
        if (data.length) {
          try {
            onEvent(type, data.join('\n'));
          } catch {
            // A bad handler must not kill the stream.
          }
        }
      }
      if (seen > MAX_TEXT) {
        schedule(0);
        x.abort();
      }
    };
    x.onreadystatechange = () => {
      if (x !== xhr) return;
      // (A page that answers for the server, as to sign in to a Wi-Fi, has another type.)
      const type = x.readyState >= 3 ? x.getResponseHeader('Content-Type') : null;
      if (x.status === 200 && type?.startsWith('text/event-stream')) {
        if (!opened) {
          opened = true;
          delay = 2000;
          opts.onOpen?.();
        }
        heard();
        read();
      }
      if (x.readyState === 4) {
        if (x.status === 401) opts.onRefused?.();
        opts.onLost?.(opened);
        schedule(x.status === 401 ? 60_000 : delay);
        delay = Math.min(delay * 2, 30_000);
      }
    };
    x.send();
  };

  const schedule = (ms: number) => {
    if (closed || retry) return;
    clearTimeout(silence);
    xhr = null;
    retry = setTimeout(() => {
      retry = null;
      connect();
    }, ms);
  };

  connect();
  return {
    close() {
      closed = true;
      if (retry) clearTimeout(retry);
      clearTimeout(silence);
      const x = xhr;
      xhr = null;
      x?.abort();
    },
  };
}
