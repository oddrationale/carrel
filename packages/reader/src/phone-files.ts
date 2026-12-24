/**
 * How the reader page inside the Android app gets a book that is on the phone (see "The page in the app" in
 * README.md). The page has no address to load anything from and no access to files. It asks the app for bytes,
 * and the app only has two things to give: the book that is open, and the parts of PDF.js. A file's name or
 * path is never part of the question.
 */
export type PhoneFile = 'book' | 'pdfjs';

/** What the page asks. `begin` up to, and not including, `end`. */
export interface ReadFile {
  type: 'readFile';
  id: number;
  file: PhoneFile;
  begin: number;
  end: number;
}

/** What the app answers, by calling `window.carrelPhone.receive`. */
export interface FileBytes {
  id: number;
  /** In base64: only text goes from the app to the page. */
  data?: string;
  /** Instead of `data`: the file can't be read. */
  failed?: true;
}

/** A multiple of three, so that no piece of base64 ends in padding. */
const PIECE = 768 * 1024;
/** So that the next piece is on its way while the page unpacks one. */
const AT_ONCE = 3;

type Post = (message: ReadFile) => void;

const bytesOf = (base64: string): Uint8Array<ArrayBuffer> => {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
};

export function createPhoneFiles(post: Post) {
  const waiting = new Map<number, (answer: FileBytes) => void>();
  let last = 0;

  const piece = (file: PhoneFile, begin: number, end: number, signal?: AbortSignal | null) =>
    new Promise<Uint8Array<ArrayBuffer>>((done, fail) => {
      signal?.throwIfAborted();
      const id = ++last;
      const stop = () => {
        waiting.delete(id);
        fail(signal!.reason as Error);
      };
      signal?.addEventListener('abort', stop, { once: true });
      waiting.set(id, ({ data }) => {
        signal?.removeEventListener('abort', stop);
        const bytes = data === undefined ? null : bytesOf(data);
        if (bytes?.length === end - begin) done(bytes);
        else fail(new TypeError('The file on the phone can’t be read.'));
      });
      post({ type: 'readFile', id, file, begin, end });
    });

  /** In pieces: the messages between app and page shouldn't get too large. */
  const read = async (
    file: PhoneFile,
    begin: number,
    end: number,
    signal?: AbortSignal | null,
  ): Promise<Uint8Array<ArrayBuffer>[]> => {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let next = begin;
    const some = async () => {
      while (next < end) {
        const from = next;
        next = Math.min(end, from + PIECE);
        parts[(from - begin) / PIECE] = await piece(file, from, next, signal);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, some));
    return parts;
  };

  return {
    read,
    receive: (answer: FileBytes) => {
      const done = waiting.get(answer.id);
      waiting.delete(answer.id);
      done?.(answer);
    },
    /** As if the book of this many bytes were on a server, with Range requests. For anything else: 404. */
    fetchBook:
      (address: string, size: number): typeof fetch =>
      async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, address);
        if (url.href !== address) return new Response(null, { status: 404 });
        const range = /^bytes=(\d*)-(\d*)$/.exec(new Headers(init?.headers).get('range') ?? '');
        if (!range) return new Response(new Blob(await read('book', 0, size, init?.signal)));
        const [, from, to] = range;
        const begin = from ? Number(from) : Math.max(0, size - Number(to));
        const end = from && to ? Math.min(size, Number(to) + 1) : size;
        if (begin >= end) return new Response(null, { status: 416 });
        return new Response(new Blob(await read('book', begin, end, init?.signal)), {
          status: 206,
          headers: { 'content-range': `bytes ${begin}-${end - 1}/${size}` },
        });
      },
  };
}
