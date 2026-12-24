import type { PdfProblem } from './types.js';

/** What PDF.js asks for at a time, at least. */
export const CHUNK = 64 * 1024;
/** Fetched at once from both ends: the last bytes of a PDF say where everything is. */
const FIRST = CHUNK * 2;
const LAST = CHUNK * 2;
export const DAMAGED = 'The file is damaged, or it isn’t really a PDF.';
const WHOLE = 'It is a large file, and your server can’t send it in parts.';
const PAUSES = [500, 1500, 4000, 8000, 15_000];

export class PdfError extends Error {
  constructor(
    readonly problem: PdfProblem,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'PdfError';
  }
}

const signedOut = (cause?: unknown) =>
  new PdfError('signed-out', 'You’re signed out. Sign in, then open the book again.', { cause });

export interface SourceOptions {
  url: string;
  fetch: typeof fetch;
  renewUrl?: () => Promise<string>;
  /** Without Range requests the whole file has to be kept in memory. Not when it is larger than this. */
  maxWhole: number;
  /** A part doesn't come, and is being tried again (true), or everything is well again. */
  onWaiting?: (waiting: boolean) => void;
}

/**
 * Reads parts of the PDF from the server. What is lost on the way is asked for again for as long as the book
 * is open: on a phone the connection comes and goes, and a page that hasn't come yet can still come.
 */
export class PdfSource {
  length = 0;
  /** Set when the server doesn't do Range requests and sent all of it. */
  whole: Uint8Array | null = null;
  /** Bytes given to PDF.js, which keeps them until the document is closed. */
  given = 0;
  /** Until the book is open, give up after a few tries and say so. */
  patient = false;
  readonly #ends: { begin: number; bytes: Uint8Array }[] = [];
  readonly #stop = new AbortController();
  readonly #late = new Set<object>();
  #url: string;
  #renewing: Promise<void> | null = null;

  get signal(): AbortSignal {
    return this.#stop.signal;
  }

  constructor(private readonly opts: SourceOptions) {
    this.#url = opts.url;
  }

  async open(): Promise<void> {
    // The end is a guess that saves a round trip. Nothing depends on it.
    const end = this.#request(`bytes=-${LAST}`)
      .then(async (res) => {
        const at = /^bytes (\d+)-/.exec(res.headers.get('content-range') ?? '');
        if (res.status !== 206 || !at) return void res.body?.cancel();
        return { begin: Number(at[1]), bytes: new Uint8Array(await res.arrayBuffer()) };
      })
      .catch(() => undefined);
    await this.#persist(async () => {
      const res = await this.#request(`bytes=0-${FIRST - 1}`);
      const size = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
      if (res.status === 206 && size) {
        this.#ends.push({ begin: 0, bytes: new Uint8Array(await res.arrayBuffer()) });
        this.length = Number(size[1]);
      } else {
        this.whole = await this.#all(res);
        this.length = this.whole.length;
      }
    });
    if (this.whole || this.length <= FIRST) return;
    const last = await end;
    if (last) this.#ends.push(last);
  }

  /** The bytes from `begin` up to `end`, however long it takes. */
  async read(begin: number, end: number): Promise<Uint8Array> {
    this.given += end - begin;
    for (const part of this.#ends)
      if (begin >= part.begin && end <= part.begin + part.bytes.length)
        return part.bytes.slice(begin - part.begin, end - part.begin);
    return this.#persist(async () => {
      const res = await this.#request(`bytes=${begin}-${end - 1}`);
      const bytes =
        res.status === 206 ? new Uint8Array(await res.arrayBuffer()) : await this.#all(res);
      if (res.status === 206 && bytes.length === end - begin) return bytes;
      if (res.status === 200 && bytes.length === this.length) return bytes.slice(begin, end);
      throw new PdfError('damaged', 'The file changed while it was open. Open it again.');
    });
  }

  /** The whole file, unless it is too large. */
  async #all(res: Response): Promise<Uint8Array> {
    const { maxWhole } = this.opts;
    const parts: Uint8Array[] = [];
    let length = Number(res.headers.get('content-length')) || 0;
    const body = length > maxWhole ? null : res.body?.getReader();
    if (body) {
      length = 0;
      for (let next = await body.read(); !next.done; next = await body.read()) {
        parts.push(next.value);
        length += next.value.length;
        if (length > maxWhole) break;
      }
    }
    if (length > maxWhole) {
      void (body ?? res.body)?.cancel().catch(() => {});
      throw new PdfError('too-large', WHOLE);
    }
    const all = new Uint8Array(length);
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  }

  close(): void {
    this.#stop.abort();
    this.#ends.length = 0;
  }

  get closed(): boolean {
    return this.#stop.signal.aborted;
  }

  async #request(range: string): Promise<Response> {
    const { signal } = this.#stop;
    const ask = () => this.opts.fetch(this.#url, { headers: { Range: range }, signal });
    const asked = this.#url;
    let res = await ask();
    if ((res.status === 401 || res.status === 403) && this.opts.renewUrl) {
      void res.body?.cancel();
      // (Unless there has been a new one since this was asked.)
      if (this.#url === asked)
        this.#renewing ??= this.opts
          .renewUrl()
          .then((url) => void (this.#url = url))
          .finally(() => (this.#renewing = null));
      try {
        await this.#renewing;
      } catch (cause) {
        // While reading, the next try may do better. When opening it is better to say what is wrong.
        if (!this.patient) throw signedOut(cause);
        throw cause;
      }
      res = await ask();
    }
    if (res.ok) return res;
    void res.body?.cancel();
    if (res.status === 401 || res.status === 403) throw signedOut();
    if (res.status === 404 || res.status === 410)
      throw new PdfError('missing', 'The file isn’t on the server any more.');
    if (res.status === 416) throw new PdfError('damaged', DAMAGED);
    throw new Error(`HTTP ${res.status}`);
  }

  async #persist<T>(attempt: () => Promise<T>): Promise<T> {
    const me = {};
    try {
      for (let tries = 0; ; tries++) {
        try {
          return await attempt();
        } catch (error) {
          this.#stop.signal.throwIfAborted();
          if (error instanceof PdfError) throw error;
          if (!this.patient && tries >= 3)
            throw new PdfError('connection', 'The server couldn’t be reached.', { cause: error });
          if (tries >= 1) this.#setLate(me, true);
          await this.#pause(PAUSES[Math.min(tries, PAUSES.length - 1)]!);
        }
      }
    } finally {
      this.#setLate(me, false);
    }
  }

  #setLate(who: object, late: boolean): void {
    const before = this.#late.size > 0;
    if (late) this.#late.add(who);
    else this.#late.delete(who);
    const now = this.#late.size > 0;
    if (now !== before && !this.closed) this.opts.onWaiting?.(now);
  }

  /** Waits, but no longer than until the device is online again. */
  #pause(ms: number): Promise<void> {
    const { signal } = this.#stop;
    return new Promise((done, fail) => {
      const end = (then: () => void) => {
        clearTimeout(timer);
        removeEventListener('online', wake);
        signal.removeEventListener('abort', stop);
        then();
      };
      const wake = () => end(done);
      const stop = () => end(() => fail(signal.reason as Error));
      const timer = setTimeout(wake, ms);
      addEventListener('online', wake);
      signal.addEventListener('abort', stop);
    });
  }
}
