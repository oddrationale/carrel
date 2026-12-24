import { ApiError } from '@carrel/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { runDue } from '../../mobile/src/lib/later';
import { createDownloads, type Downloads } from '../../mobile/src/offline/downloads';
import { SmallFile } from '../../mobile/src/offline/small-file';
import { whyItFailed } from '../../mobile/src/offline/why';
import { folderDisk, type FolderDisk } from './folder-disk';
import { makeServer, offline } from './phone-server';

let disk: FolderDisk;
let server: ReturnType<typeof makeServer>;
let phone: Downloads;
const starts = () =>
  createDownloads({ disk, person: 'ishmael', why: whyItFailed, now: () => Date.now() });
/** The app is ended, whatever it was doing, and started again. */
const restart = (connected = true) => {
  phone.close();
  disk.restart();
  phone = starts();
  phone.connect(connected ? server.remote : null);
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
  phone.copy(editionId)?.files.map((f) => disk.text(f.uri.slice(`file://${disk.root}/`.length)));

const kept = async () => {
  phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
  await settled('moby-e');
};

beforeEach(() => {
  disk = folderDisk();
  server = makeServer(() => disk);
  phone = starts();
  phone.connect(server.remote);
});
afterEach(() => {
  phone.close();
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
    const kept = disk.all().map((f) => disk.text(f)!);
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
    expect(disk.files()).toHaveLength(1);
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

  it('is tried again by whoever runs in the background, where timers stand still', async () => {
    // (Nothing here waits by a timer: the clock is only set.)
    const clock = vi.spyOn(Date, 'now');
    const at = Date.now();
    const pass = (seconds: number) => clock.mockReturnValue(at + seconds * 1000);
    vi.stubGlobal('setTimeout', () => 0);
    try {
      pass(0);
      server.dropAfter = 6;
      phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
      while (phone.state('moby-e')?.coming?.step !== 'waiting') await Promise.resolve();
      const tries = () => server.asked.filter((a) => a.startsWith('get ')).length;
      expect(tries()).toBe(1);
      pass(4);
      runDue();
      expect(tries()).toBe(1);
      server.dropAfter = Infinity;
      pass(6);
      runDue();
      runDue();
      for (let i = 0; i < 200; i++) await Promise.resolve();
    } finally {
      vi.unstubAllGlobals();
      clock.mockRestore();
    }
    await settled('moby-e');
    expect(server.asked.filter((a) => a.startsWith('get '))).toEqual([
      'get moby-f from 0',
      'get moby-f from 6',
    ]);
    // Nothing waits any more.
    runDue();
    expect(phone.busy).toBe(false);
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

  it('starts and can be removed while the phone is full', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-e');
    phone.download(book, 'moby-a');
    await settled('moby-e');
    await settled('moby-a');
    disk.full = true;
    restart(false);
    expect(textOf('moby-e')).toEqual(['text of moby']);
    disk.makesRoom = disk.files().find((f) => f.includes('moby-a0'))!;
    phone.remove('moby-a');
    expect(disk.files()).toHaveLength(1);
    restart(false);
    expect(phone.state('moby-a')).toBeNull();
    expect(phone.state('moby-e')?.ready).toBe(true);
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

  it('is left alone when its index is broken, and found again with the server', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-a');
    phone.download(book, 'moby-e');
    await settled('moby-a');
    await settled('moby-e');
    for (const f of disk.all()) if (f.endsWith('.json')) disk.put(f, '["12",{"val');
    const files = disk.files();
    restart(false);
    restart(false);
    expect(phone.books()).toEqual([]);
    expect(disk.files()).toEqual(files);
    server.asked = [];
    // (The server can't find the file of the ebook now. The one on the phone still opens.)
    server.files.delete('moby-f');
    restart();
    await settled('moby-a');
    await phone.refresh(true);
    expect(textOf('moby-a')).toEqual(['one', 'two']);
    expect(textOf('moby-e')).toEqual(['text of moby']);
    expect(server.asked.some((a) => a.startsWith('get'))).toBe(false);
  });

  it('takes in a whole file that its index doesn’t know, and compares it with the server’s', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-a');
    phone.download(book, 'moby-e');
    await settled('moby-a');
    await settled('moby-e');
    const index = new SmallFile<{ editions: Record<string, unknown>; trash?: string[] }>(
      disk,
      'books/ishmael/moby/book',
    );
    const [record] = index.look();
    delete record!.editions['moby-e'];
    // (Nor does it matter that this was to go once.)
    record!.trash = disk
      .files()
      .filter((f) => f.includes('moby-a0'))
      .map((f) => f.split('/').at(-1)!);
    index.write(record!);
    restart(false);
    expect(textOf('moby-e')).toEqual(['text of moby']);
    expect(textOf('moby-a')).toEqual(['one', 'two']);
    server.asked = [];
    phone.connect(server.remote);
    await vi.waitFor(() => expect(server.asked).toContain('file moby-f'));
    await vi.waitFor(() => expect(phone.busy).toBe(false));
    expect(server.asked.some((x) => x.startsWith('get'))).toBe(false);
    server.ebook('moby', 'text of MOBY');
    await phone.refresh(true);
    await vi.waitFor(() => expect(textOf('moby-e')).toEqual(['text of MOBY']));
    expect(disk.files()).toHaveLength(3);
  });

  it('keeps its files while its index can’t be read, also with a full phone', async () => {
    await kept();
    const files = disk.files();
    disk.unreadable = 'books/ishmael/moby';
    restart(false);
    restart(false);
    disk.full = true;
    restart();
    server.files.delete('moby-f');
    await phone.refresh(true);
    expect(textOf('moby-e')).toEqual(['Call me Ishmael.']);
    disk.heal();
    phone.wake();
    await phone.refresh(true);
    restart(false);
    expect(textOf('moby-e')).toEqual(['Call me Ishmael.']);
    expect(disk.files()).toEqual(files);
  });
});

describe('the server’s side', () => {
  it('takes a book away that isn’t there for this person any more', async () => {
    await kept();
    server.books.delete('moby');
    await phone.refresh(true);
    expect(phone.books()).toEqual([]);
    expect(disk.files()).toEqual([]);
  });

  it('takes no edition away because the server can’t find one of its files', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-e');
    phone.download(book, 'moby-a');
    await settled('moby-e');
    await settled('moby-a');
    server.files.delete('moby-f');
    await phone.refresh(true);
    server.audio.delete('moby-a');
    await phone.refresh(true);
    restart();
    await vi.waitFor(() => expect(server.asked.at(-1)).toBe('audio moby-a'));
    expect(textOf('moby-e')).toEqual(['text of moby']);
    expect(textOf('moby-a')).toEqual(['one', 'two']);
    // This one it doesn't list any more.
    server.books.set('moby', {
      ...book,
      editions: book.editions.filter((e) => e.id !== 'moby-a'),
    });
    await phone.refresh(true);
    await vi.waitFor(() => expect(phone.state('moby-a')).toBeNull());
    expect(textOf('moby-e')).toEqual(['text of moby']);
  });

  it.each([
    ['another size than it lists', 'PK, but only a part of it'],
    ['a page of the same size', '<html>Welcome!</html>'],
    ['something else of the same size', 'Welcome to our hotel!'],
  ])('never replaces a copy by %s', async (_, wrong) => {
    const text = 'PK Call me Ishmael. x';
    phone.download(server.ebook('moby', text, {}, 'epub'), 'moby-e');
    await settled('moby-e');
    server.files.set('moby-f', wrong);
    // (Two times: once can be bad luck.)
    for (let i = 0; i < 2; i++) {
      await phone.refresh(true);
      await vi.waitFor(() => expect(phone.busy).toBe(false));
      expect(textOf('moby-e')).toEqual([text]);
    }
    restart(false);
    expect(textOf('moby-e')).toEqual([text]);
  });

  it('is asked again later when it was asked just before', async () => {
    await kept();
    await phone.refresh(true);
    vi.useFakeTimers({ now: Date.now() });
    try {
      server.ebook('moby', 'Call me Ishmael, please.');
      // The connection was gone for a moment.
      phone.connect(null);
      phone.connect(server.remote);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(phone.state('moby-e')?.coming).toBeUndefined();
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1000);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(textOf('moby-e')).toEqual(['Call me Ishmael, please.']));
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
    expect(disk.files()).toHaveLength(1);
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

  it('leaves the files of an open book until it is closed, or the app starts again', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    const both = async () => {
      phone.download(book, 'moby-a');
      phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
      await settled('moby-a');
      await settled('moby-e');
      const uri = phone.copy('moby-e')!.files[0]!.uri;
      return () => disk.text(uri.slice(`file://${disk.root}/`.length)) !== null;
    };
    let there = await both();
    let close = phone.hold('moby-e');
    const again = phone.hold('moby-e');
    phone.remove('moby-e');
    expect(phone.state('moby-e')).toBeNull();
    expect(there()).toBe(true);
    close();
    close();
    expect(there()).toBe(true);
    again();
    expect(there()).toBe(false);
    expect(textOf('moby-a')).toEqual(['one', 'two']);

    // The server doesn't list it any more.
    there = await both();
    close = phone.hold('moby-e');
    server.books.set('moby', { ...book, editions: book.editions.filter((e) => e.id === 'moby-a') });
    await phone.refresh(true);
    await vi.waitFor(() => expect(phone.state('moby-e')).toBeNull());
    expect(there()).toBe(true);
    // The app is ended while it is open.
    restart(false);
    expect(there()).toBe(false);

    // The whole book, and a newer version of it.
    phone.remove('moby-a');
    server.books.delete('moby');
    phone.connect(server.remote);
    await kept();
    close = phone.hold('moby-e');
    const uri = phone.copy('moby-e')!.files[0]!.uri;
    there = () => disk.text(uri.slice(`file://${disk.root}/`.length)) !== null;
    server.ebook('moby', 'Call me Ishmael, please.');
    await phone.refresh(true);
    await vi.waitFor(() => expect(textOf('moby-e')).toEqual(['Call me Ishmael, please.']));
    expect(there()).toBe(true);
    phone.remove('moby-e');
    expect(there()).toBe(true);
    close();
    expect(disk.all()).toEqual([]);
  });
});

describe('an audiobook that got a chapter after its page was opened', () => {
  it('counts that chapter too when it looks for room', async () => {
    const old = server.audiobook('moby', ['one', 'two']);
    server.audiobook('moby', ['one', 'two', 'a much longer third'], 2);
    disk.room = 100 * 1024 * 1024 + 10;
    phone.download(old, 'moby-a');
    await step('moby-a', 'problem');
    expect(phone.state('moby-a')?.coming).toMatchObject({
      done: 0,
      total: 25,
      problem: 'There isn’t enough room on this phone. 25 B more is needed, and 100 MB is free.',
    });
    disk.room *= 2;
    phone.download(old, 'moby-a');
    await settled('moby-a');
    expect(textOf('moby-a')).toEqual(['one', 'two', 'a much longer third']);
  });
});

describe('an audiobook that is removed while it plays', () => {
  it('goes when it is closed, also when its ebook was downloaded meanwhile', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-a');
    await settled('moby-a');
    const close = phone.hold('moby-a');
    phone.remove('moby-a');
    phone.download(book, 'moby-e');
    await settled('moby-e');
    expect(disk.files()).toHaveLength(3);
    close();
    expect(textOf('moby-e')).toEqual(['text of moby']);
    expect(disk.files()).toHaveLength(1);
  });

  it('goes at the next start when the app is ended first', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-a');
    await settled('moby-a');
    phone.hold('moby-a');
    phone.remove('moby-a');
    phone.download(book, 'moby-e');
    await settled('moby-e');
    restart(false);
    expect(disk.files()).toHaveLength(1);
  });

  it('stays when it is downloaded again', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-a');
    await settled('moby-a');
    const close = phone.hold('moby-a');
    phone.remove('moby-a');
    phone.download(book, 'moby-a');
    await settled('moby-a');
    close();
    expect(textOf('moby-a')).toEqual(['one', 'two']);
    // It was all still there.
    expect(server.asked.filter((what) => what.startsWith('get'))).toHaveLength(2);
  });
});

describe('while the person has to sign in again', () => {
  it('keeps the books, and goes on after that', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-e');
    await settled('moby-e');
    server.down = () => new ApiError(401, 'unauthorized', 'Your session has ended. Sign in again.');
    phone.download(book, 'moby-a');
    await step('moby-a', 'waiting');
    restart(false);
    expect(textOf('moby-e')).toEqual(['text of moby']);
    expect(server.asked).toContain('ended');
    server.down = null;
    phone.connect(server.remote);
    await settled('moby-a');
  });

  it('says nothing of it for someone who has left by then', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    let refuse = () => {};
    const remote = {
      ...server.remote,
      file: () =>
        new Promise<never>((_, reject) => {
          refuse = () => reject(new ApiError(401, 'unauthorized', 'Sign in again.'));
        }),
    };
    phone.connect(remote);
    phone.download(book, 'moby-e');
    await new Promise((r) => setTimeout(r, 5));
    phone.close();
    refuse();
    await new Promise((r) => setTimeout(r, 5));
    expect(server.asked).not.toContain('ended');
  });
});
