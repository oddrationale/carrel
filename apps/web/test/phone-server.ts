import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError, type AudioResponse, type BookDetail, type LibraryCatalog } from '@carrel/client';
import type { Remote } from '../../mobile/src/offline/downloads';
import type { FolderDisk } from './folder-disk';

const tagOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
const gone = () => new ApiError(404, 'not_found', 'Not found.');
export const offline = () => new ApiError(0, 'network_error', 'Can’t reach the server.');

/** For a client in a test that isn't about bookmarks, highlights or flashcards. */
export const noMarksOrCards = {
  bookmarks: () => Promise.reject(offline()),
  putBookmark: () => Promise.reject(offline()),
  deleteBookmark: () => Promise.reject(offline()),
  highlights: () => Promise.reject(offline()),
  putHighlight: () => Promise.reject(offline()),
  placeHighlight: () => Promise.reject(offline()),
  deleteHighlight: () => Promise.reject(offline()),
  audio: () => Promise.reject(offline()),
  studyCards: () => Promise.reject(offline()),
  review: () => Promise.reject(offline()),
  undoReview: () => Promise.reject(offline()),
};

/** A server with books in it, which can be out of reach, and drop the connection halfway a file. */
export function makeServer(getDisk: () => FolderDisk) {
  const files = new Map<string, string>();
  const books = new Map<string, BookDetail>();
  const audio = new Map<string, AudioResponse>();
  const server = {
    files,
    books,
    audio,
    shelves: new Map<string, string>(),
    down: null as null | (() => unknown),
    /** How many characters of a file arrive before the connection drops. */
    dropAfter: Infinity,
    /** What arrives isn't what was sent. */
    garble: 0,
    /** Waits here in the middle of a file. */
    hold: null as null | Promise<void>,
    asked: [] as string[],
    ebook(id: string, text: string, extra: Partial<BookDetail> = {}, ext = 'txt') {
      files.set(`${id}-f`, text);
      const old = books.get(id);
      const edition = {
        id: `${id}-e`,
        kind: 'ebook',
        format: 'epub',
        title: id,
        sizeBytes: text.length,
        files: [{ id: `${id}-f`, name: `${id}.${ext}`, sizeBytes: text.length, mime: '', url: '' }],
      };
      const others = old?.editions.filter((e) => e.id !== edition.id) ?? [];
      const book = { id, title: id, editions: [edition, ...others], ...extra };
      books.set(id, book as unknown as BookDetail);
      return books.get(id)!;
    },
    audiobook(id: string, parts: string[], version = 1) {
      const book = books.get(id) ?? server.ebook(id, `text of ${id}`);
      parts.forEach((text, i) => files.set(`${id}-a${i}`, text));
      const list = parts.map((text, i) => ({
        id: `${id}-a${i}`,
        name: `${i}.mp3`,
        sizeBytes: text.length,
        mime: '',
        url: '',
      }));
      audio.set(`${id}-a`, {
        tracks: list.map((f, index) => ({
          index,
          fileId: f.id,
          url: `/signed/${f.id}?secret`,
          durationMs: 1000,
          startMs: index * 1000,
        })),
        chapters: [{ index: 0, title: 'One', startMs: 0, endMs: parts.length * 1000 }],
        durationMs: parts.length * 1000,
      });
      const edition = {
        id: `${id}-a`,
        kind: 'audiobook',
        format: 'mp3',
        title: id,
        version,
        sizeBytes: parts.join('').length,
        files: list,
      };
      const next = {
        ...book,
        editions: [...book.editions.filter((e) => e.id !== edition.id), edition],
      } as unknown as BookDetail;
      books.set(id, next);
      return next;
    },
  };
  const answer = <T>(what: string, value: T | undefined): T => {
    if (getDisk().ended) throw offline();
    server.asked.push(what);
    if (server.down) throw server.down();
    if (value === undefined) throw gone();
    return structuredClone(value);
  };
  const remote: Remote = {
    server: 'https://a',
    headers: () => ({ Authorization: 'Bearer whale' }),
    addressOf: (id) => `https://a/files/${id}`,
    book: async (id) => answer(`book ${id}`, books.get(id)),
    audio: async (id) => answer(`audio ${id}`, audio.get(id)),
    file: async (id) => {
      const text = answer(`file ${id}`, files.get(id));
      return { tag: tagOf(text), size: text.length };
    },
    async download({ id, to, from, tag, onProgress, signal }) {
      const disk = getDisk();
      const text = answer(`get ${id} from ${from}`, files.get(id));
      const path = fileURLToPath(`file://${disk.root}/${to}`);
      mkdirSync(dirname(path), { recursive: true });
      // (As the native code does: another version comes whole.)
      const start = tagOf(text) === tag ? from : 0;
      if (!start) writeFileSync(path, '');
      let rest = text.slice(start, start + server.dropAfter);
      if (server.garble > 0) {
        server.garble--;
        rest = rest.replace(/./, '#');
      }
      const half = Math.ceil(rest.length / 2);
      appendFileSync(path, rest.slice(0, half));
      onProgress();
      if (server.hold) await server.hold;
      if (signal.aborted || disk.ended) throw new Error('cancelled');
      if (disk.full) throw new Error('write failed: ENOSPC (No space left on device)');
      appendFileSync(path, rest.slice(half));
      if (start + rest.length < text.length) throw new Error('unexpected end of stream');
    },
    ended: () => void server.asked.push('ended'),
    cover: async (url) => new TextEncoder().encode(answer(`cover ${url}`, url)),
  };
  return Object.assign(server, {
    remote,
    /** Every book there is, and the shelves, as `GET /library/catalog` has them. */
    async libraryCatalog(tag?: string) {
      const catalog = answer('catalog', {
        books: [...books.values()].map((b) => ({
          id: b.id,
          title: b.title,
          ...(b.shared ? { shared: true } : {}),
          filesTag: b.editions.map((e) => e.id).join(),
        })),
        shelves: [...server.shelves].map(([id, name]) => ({ id, name, bookIds: [] })),
      }) as unknown as LibraryCatalog;
      const now = tagOf(JSON.stringify(catalog));
      return now === tag ? null : { tag: now, catalog };
    },
  });
}
