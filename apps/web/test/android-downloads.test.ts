import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError, type AudioResponse, type BookDetail } from '@carrel/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createDownloads, type Downloads, type Remote } from '../../mobile/src/offline/downloads';
import { whyItFailed } from '../../mobile/src/offline/why';
import { folderDisk } from './folder-disk';

const tagOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
const gone = () => new ApiError(404, 'not_found', 'Not found.');
const offline = () => new ApiError(0, 'network_error', 'Your server didn’t answer.');

/** A server with books in it, which can be out of reach, and drop the connection halfway a file. */
function makeServer() {
  const files = new Map<string, string>();
  const books = new Map<string, BookDetail>();
  const audio = new Map<string, AudioResponse>();
  const server = {
    files,
    books,
    audio,
    down: null as null | (() => unknown),
    /** How many characters of a file arrive before the connection drops. */
    dropAfter: Infinity,
    /** What arrives isn't what was sent. */
    garble: 0,
    /** Waits here in the middle of a file. */
    hold: null as null | Promise<void>,
    asked: [] as string[],
    ebook(id: string, text: string, extra: Partial<BookDetail> = {}) {
      files.set(`${id}-f`, text);
      const old = books.get(id);
      const edition = {
        id: `${id}-e`,
        kind: 'ebook',
        format: 'epub',
        title: id,
        sizeBytes: text.length,
        files: [{ id: `${id}-f`, name: `${id}.epub`, sizeBytes: text.length, mime: '', url: '' }],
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
    server.asked.push(what);
    if (server.down) throw server.down();
    if (value === undefined) throw gone();
    return structuredClone(value);
  };
  const remote: Remote = {
    book: async (id) => answer(`book ${id}`, books.get(id)),
    audio: async (id) => answer(`audio ${id}`, audio.get(id)),
    file: async (id) => {
      const text = answer(`file ${id}`, files.get(id));
      return { tag: tagOf(text), size: text.length };
    },
    async download({ id, to, from, tag, onProgress, signal }) {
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
      if (signal.aborted) throw new Error('cancelled');
      if (disk.full) throw new Error('write failed: ENOSPC (No space left on device)');
      appendFileSync(path, rest.slice(half));
      if (start + rest.length < text.length) throw new Error('unexpected end of stream');
    },
    cover: async (url, to) => disk.write(to, answer(`cover ${url}`, url)),
  };
  return Object.assign(server, { remote });
}

let disk: ReturnType<typeof folderDisk>;
let server: ReturnType<typeof makeServer>;
let phone: Downloads;
const starts = () => createDownloads({ disk, why: whyItFailed });
/** The app is ended, whatever it was doing, and started again. */
const restart = (connected = true) => {
  phone.ended();
  phone = starts();
  phone.signedIn('ishmael', connected ? server.remote : null);
};
const settled = async (editionId: string) => {
  await vi.waitFor(() => {
    const s = phone.state(editionId);
    expect(s?.ready && !s.coming).toBe(true);
  });
};
const step = (editionId: string, is: string) =>
  vi.waitFor(() => expect(phone.state(editionId)?.coming?.step).toBe(is));
const textOf = (editionId: string) =>
  phone.copy(editionId)?.files.map((f) => disk.read(f.uri.slice(`file://${disk.root}/`.length)));

beforeEach(() => {
  disk = folderDisk();
  server = makeServer();
  phone = starts();
  phone.signedIn('ishmael', server.remote);
});
afterEach(() => {
  phone.ended();
  disk.end();
});

describe('a book on the phone', () => {
  it('is there after a restart without a connection, and says what it takes', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    expect(phone.state('moby-e')?.ready).toBe(false);
    await settled('moby-e');
    server.down = offline;
    restart();
    expect(phone.state('moby-e')).toEqual({ ready: true, bytes: 16 });
    expect(textOf('moby-e')).toEqual(['Call me Ishmael.']);
    expect(phone.book('moby')?.title).toBe('moby');
  });

  it('has all parts of an audiobook, and no signed address', async () => {
    phone.download(server.audiobook('moby', ['one', 'two', 'three']), 'moby-a');
    await settled('moby-a');
    restart(false);
    expect(textOf('moby-a')).toEqual(['one', 'two', 'three']);
    expect(phone.copy('moby-a')?.audio?.chapters[0]?.title).toBe('One');
    const kept = disk.files().map((f) => disk.read(f)!);
    expect(kept.join()).not.toContain('signed');
  });

  it('goes from the phone when it is removed, and nothing of it is left', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.', { coverUrl: '/c?v=1' }), 'moby-e');
    await settled('moby-e');
    await vi.waitFor(() => expect(phone.cover({ id: 'moby' })).toBeTruthy());
    phone.remove('moby-e');
    expect(phone.state('moby-e')).toBeNull();
    expect(disk.files()).toEqual([]);
  });

  it('keeps the ebook when the audiobook is removed', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-e');
    phone.download(book, 'moby-a');
    await settled('moby-e');
    await settled('moby-a');
    phone.remove('moby-a');
    restart(false);
    expect(phone.state('moby-a')).toBeNull();
    expect(textOf('moby-e')).toEqual(['text of moby']);
    expect(disk.files()).toHaveLength(2);
  });
});

describe('a download', () => {
  it('goes on where it stopped, after the app was ended', async () => {
    const book = server.ebook('moby', 'Call me Ishmael.');
    server.dropAfter = 6;
    phone.download(book, 'moby-e');
    await step('moby-e', 'waiting');
    expect(phone.state('moby-e')).toMatchObject({ ready: false, coming: { done: 6, total: 16 } });
    expect(phone.copy('moby-e')).toBeNull();
    server.dropAfter = Infinity;
    restart();
    await settled('moby-e');
    expect(textOf('moby-e')).toEqual(['Call me Ishmael.']);
    expect(server.asked).toContain('get moby-f from 6');
  });

  it('starts a file anew when it is another version by now', async () => {
    const book = server.ebook('moby', 'Call me Ishmael.');
    server.dropAfter = 6;
    phone.download(book, 'moby-e');
    await step('moby-e', 'waiting');
    server.ebook('moby', 'Call me Pip, not');
    server.dropAfter = Infinity;
    restart();
    await settled('moby-e');
    expect(textOf('moby-e')).toEqual(['Call me Pip, not']);
  });

  it('gets only the parts that are missing', async () => {
    const book = server.audiobook('moby', ['one', 'two', 'three']);
    server.files.delete('moby-a2');
    phone.download(book, 'moby-a');
    await vi.waitFor(() => expect(server.asked).toContain('file moby-a2'));
    server.files.set('moby-a2', 'three');
    server.asked = [];
    restart();
    await settled('moby-a');
    expect(server.asked.filter((a) => a.startsWith('get'))).toEqual(['get moby-a2 from 0']);
  });

  it('is never shown as complete when it arrived damaged', async () => {
    server.garble = 1;
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await settled('moby-e');
    // Once was bad luck, and it was fetched again. Twice isn't.
    expect(textOf('moby-e')).toEqual(['Call me Ishmael.']);
    server.garble = 2;
    phone.download(server.ebook('pip', 'Pip the cabin boy'), 'pip-e');
    await step('pip-e', 'problem');
    expect(phone.state('pip-e')).toMatchObject({ ready: false, coming: { done: 0 } });
    expect(phone.state('pip-e')?.coming?.problem).toMatch(/damaged/);
  });

  it('says so when the phone is full, before and while it writes', async () => {
    const book = server.ebook('moby', 'Call me Ishmael.');
    disk.room = 50 * 1024 * 1024;
    phone.download(book, 'moby-e');
    await step('moby-e', 'problem');
    expect(phone.state('moby-e')?.coming?.problem).toBe(
      'There isn’t enough room on this phone. 16 B more is needed, and 50 MB is free.',
    );
    disk.room = 10 * 1024 ** 3;
    let goOn = () => {};
    server.hold = new Promise((r) => (goOn = r));
    phone.download(book, 'moby-e');
    await step('moby-e', 'running');
    await vi.waitFor(() => expect(server.asked).toContain('get moby-f from 0'));
    disk.full = true;
    goOn();
    await step('moby-e', 'problem');
    expect(phone.state('moby-e')?.coming?.problem).toMatch(/enough room/);
    disk.full = false;
    server.hold = null;
    phone.download(book, 'moby-e');
    await settled('moby-e');
  });

  it('stays stopped after a restart, and leaves nothing', async () => {
    const book = server.ebook('moby', 'Call me Ishmael.');
    server.hold = new Promise(() => {});
    phone.download(book, 'moby-e');
    await vi.waitFor(() => expect(phone.state('moby-e')?.coming?.done).toBe(8));
    phone.remove('moby-e');
    restart();
    expect(phone.state('moby-e')).toBeNull();
    expect(disk.files()).toEqual([]);
  });

  it('is whole or not there when Android ends the app while the list is written', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await settled('moby-e');
    disk.diesAt = 'books/ishmael/moby/book.json';
    expect(() => phone.saw(server.ebook('moby', 'Call me Ishmael.', { title: 'New' }))).toThrow();
    disk.diesAt = null;
    restart(false);
    expect(phone.state('moby-e')?.ready).toBe(true);
  });
});

describe('the server’s side', () => {
  const kept = async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await settled('moby-e');
  };

  it('takes a book away that isn’t there for this person any more', async () => {
    await kept();
    server.books.delete('moby');
    await phone.refresh(true);
    expect(phone.books()).toEqual([]);
    expect(disk.files()).toEqual([]);
  });

  it.each([
    ['no connection', offline],
    ['an error', () => new ApiError(500, 'internal', 'Something went wrong.')],
    ['a proxy without the server', () => new ApiError(404, 'http_404', 'Not Found')],
    ['the page of a hotel', () => new ApiError(401, 'http_401', 'Unauthorized')],
    ['a session that ended', () => new ApiError(401, 'unauthorized', 'Sign in again.')],
    ['an answer that makes no sense', () => new TypeError('undefined is not an object')],
  ])('never takes a book away because of %s', async (_, down) => {
    await kept();
    server.down = down;
    await phone.refresh(true);
    restart();
    await phone.refresh(true);
    expect(phone.state('moby-e')?.ready).toBe(true);
    expect(textOf('moby-e')).toEqual(['Call me Ishmael.']);
  });

  it('keeps the old version until the new one is complete', async () => {
    await kept();
    server.ebook('moby', 'Call me Ishmael, please.');
    server.dropAfter = 10;
    await phone.refresh(true);
    await step('moby-e', 'waiting');
    expect(textOf('moby-e')).toEqual(['Call me Ishmael.']);
    restart();
    await step('moby-e', 'waiting');
    expect(phone.state('moby-e')?.ready).toBe(true);
    server.dropAfter = Infinity;
    phone.wake();
    await settled('moby-e');
    expect(textOf('moby-e')).toEqual(['Call me Ishmael, please.']);
    expect(disk.files()).toHaveLength(2);
  });

  it('sees a new version that is just as long', async () => {
    await kept();
    server.ebook('moby', 'Call me Ahab, eh?'.slice(0, 16));
    await phone.refresh(true);
    await settled('moby-e');
    expect(textOf('moby-e')).toEqual(['Call me Ahab, eh']);
  });

  it('takes over new chapters without fetching the parts again', async () => {
    phone.download(server.audiobook('moby', ['one', 'two']), 'moby-a');
    await settled('moby-a');
    server.audio.get('moby-a')!.chapters[0]!.title = 'Loomings';
    server.asked = [];
    await phone.refresh(true);
    expect(phone.copy('moby-a')?.audio?.chapters[0]?.title).toBe('Loomings');
    expect(server.asked.some((a) => a.startsWith('get'))).toBe(false);
  });

  it('leaves the files of an open book until it is closed', async () => {
    await kept();
    const close = phone.hold('moby-e');
    const uri = phone.copy('moby-e')!.files[0]!.uri;
    const there = () => disk.read(uri.slice(`file://${disk.root}/`.length)) !== null;
    server.ebook('moby', 'Call me Ishmael, please.');
    await phone.refresh(true);
    await settled('moby-e');
    expect(there()).toBe(true);
    phone.remove('moby-e');
    expect(there()).toBe(true);
    close();
    expect(disk.files()).toEqual([]);
  });
});

describe('whose books they are', () => {
  it('shows nobody else’s, and takes them away when someone else signs in', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await settled('moby-e');
    phone.signedIn('ahab', server.remote);
    expect(phone.books()).toEqual([]);
    expect(phone.copy('moby-e')).toBeNull();
    expect(disk.files()).toEqual([]);
  });

  it('keeps them when the session has ended by itself, and goes on after signing in again', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-e');
    await settled('moby-e');
    server.down = () => new ApiError(401, 'unauthorized', 'Your session has ended. Sign in again.');
    phone.download(book, 'moby-a');
    await step('moby-a', 'waiting');
    restart(false);
    expect(textOf('moby-e')).toEqual(['text of moby']);
    server.down = null;
    phone.signedIn('ishmael', server.remote);
    await settled('moby-a');
  });

  it('takes everything away when they sign out, also what was on its way', async () => {
    server.hold = new Promise(() => {});
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await step('moby-e', 'running');
    phone.forget();
    expect(phone.books()).toEqual([]);
    expect(disk.files()).toEqual([]);
  });
});
