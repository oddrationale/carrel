import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createDownloads, type Downloads } from '../../mobile/src/offline/downloads';
import { whyItFailed } from '../../mobile/src/offline/why';
import { fakeCarrier, type FakeCarrier } from './fake-carrier';
import { folderDisk, type FolderDisk } from './folder-disk';
import { makeServer, offline } from './phone-server';

let disk: FolderDisk;
let server: ReturnType<typeof makeServer>;
let carrier: FakeCarrier;
let phone: Downloads;
const starts = (person = 'ishmael') => createDownloads({ disk, person, why: whyItFailed, carrier });
const step = (id: string) => phone.state(id)?.coming?.step;
const handed = (...ids: string[]) =>
  vi.waitFor(() => expect(carrier.entries().map((e) => e.id)).toEqual(ids));
const got = () => server.asked.filter((a) => a.startsWith('get'));
/** Android ends the app, and the download goes on. */
const ended = async (meanwhile: () => void) => {
  carrier.appEnds();
  disk.ended = true;
  await new Promise((r) => setTimeout(r));
  meanwhile();
  disk.restart();
  phone = starts();
};

beforeEach(() => {
  disk = folderDisk();
  server = makeServer(() => disk);
  carrier = fakeCarrier(server.files);
  phone = starts();
  phone.connect(server.remote);
});
afterEach(() => {
  phone.close();
  disk.end();
});

describe('a download that Android carries', () => {
  it('is never fetched here as well, and opens when all of it is there', async () => {
    phone.download(server.audiobook('moby', ['one', 'two']), 'moby-a');
    await handed('moby-a');
    expect(carrier.headers).toEqual({ Authorization: 'Bearer whale' });
    carrier.work(2);
    expect(phone.state('moby-a')).toMatchObject({
      ready: false,
      coming: { step: 'running', done: 2, total: 6 },
    });
    phone.wake();
    carrier.work();
    expect(phone.state('moby-a')?.ready).toBe(false);
    carrier.work();
    expect(phone.state('moby-a')).toEqual({ ready: true, bytes: 6 });
    expect(got()).toEqual([]);
    expect(phone.busy).toBe(false);
  });

  it('is there after it went on without the app, also without a connection', async () => {
    phone.download(server.audiobook('moby', ['one', 'two']), 'moby-a');
    await handed('moby-a');
    carrier.work(2);
    await ended(() => {
      carrier.work();
      carrier.work();
    });
    server.down = offline;
    expect(phone.state('moby-a')?.ready).toBe(true);
  });

  it('goes on undisturbed when the app is opened in the middle', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
    await ended(() => carrier.work(4));
    carrier.log = [];
    phone.connect(server.remote);
    expect(step('moby-e')).toBe('running');
    await new Promise((r) => setTimeout(r, 20));
    expect(carrier.log).toEqual([]);
    carrier.work();
    expect(phone.state('moby-e')?.ready).toBe(true);
  });

  it('hands over everything at once, while the app is still open', async () => {
    const book = server.audiobook('moby', ['one', 'two']);
    phone.download(book, 'moby-e');
    phone.download(book, 'moby-a');
    await handed('moby-e', 'moby-a');
    carrier.work(1);
    expect([step('moby-e'), step('moby-a')]).toEqual(['running', 'queued']);
  });

  it('says what it waits for', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
    expect(phone.state('moby-e')?.coming).not.toHaveProperty('forWifi');
    phone.wifiOnly = true;
    expect(phone.state('moby-e')?.coming).toMatchObject({ step: 'waiting', forWifi: true });
  });

  it('has let go of the files before they are removed', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
    carrier.work(4);
    phone.remove('moby-e');
    expect(carrier.entries()).toEqual([]);
    expect(disk.files()).toEqual([]);
  });

  it('leaves nothing when it was cancelled in the notification, but an older copy', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
    carrier.work();
    phone.saw(server.ebook('moby', 'Call me Ahab, instead.'));
    await handed('moby-e');
    phone.download(server.ebook('pip', 'Pip the cabin boy'), 'pip-e');
    await handed('moby-e', 'pip-e');
    await ended(() => {
      carrier.fail('moby-e', 'cancelled');
      carrier.fail('pip-e', 'cancelled');
    });
    phone.connect(server.remote);
    expect(phone.state('moby-e')).toEqual({ ready: true, bytes: 16 });
    expect(phone.state('pip-e')).toBeNull();
    expect(carrier.state().results).toEqual({});
  });
});

describe('a cancel in the notification', () => {
  const cancelled = () => ended(() => carrier.fail('moby-e', 'cancelled'));
  const awhile = () => new Promise((r) => setTimeout(r, 20));
  beforeEach(async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
  });

  it('is told again until it is written down', async () => {
    await cancelled();
    // The phone is full, and the app is ended again before there is room.
    disk.full = true;
    const remove = disk.remove.bind(disk);
    disk.remove = () => {
      throw new Error('remove failed: EIO');
    };
    phone.connect(server.remote);
    await awhile();
    phone.wake();
    await awhile();
    expect(carrier.state().results).toEqual({ 'moby-e': 'cancelled' });
    disk.remove = remove;
    await ended(() => disk.heal());
    phone.connect(server.remote);
    await awhile();
    expect(phone.state('moby-e')).toBeNull();
    expect(carrier.state().results).toEqual({});
    expect(carrier.entries()).toEqual([]);
  });

  it('is done once there is room again, without a new start', async () => {
    disk.full = true;
    const remove = disk.remove.bind(disk);
    disk.remove = () => {
      throw new Error('remove failed: EIO');
    };
    carrier.fail('moby-e', 'cancelled');
    disk.remove = remove;
    expect(carrier.state().results).toEqual({ 'moby-e': 'cancelled' });
    disk.heal();
    phone.wake();
    expect(carrier.state().results).toEqual({});
    await ended(() => {});
    expect(phone.state('moby-e')).toBeNull();
  });

  it('is told again too when another file of the book stays', async () => {
    carrier.work();
    const book = server.audiobook('moby', ['one']);
    phone.saw(book);
    phone.download(book, 'moby-a');
    await handed('moby-a');
    disk.full = true;
    carrier.fail('moby-a', 'cancelled');
    phone.wake();
    expect(carrier.state().results).toEqual({ 'moby-a': 'cancelled' });
    disk.heal();
    phone.wake();
    expect(carrier.state().results).toEqual({});
    expect(phone.state('moby-e')?.ready).toBe(true);
  });

  it('waits until the book’s index can be read', async () => {
    await ended(() => {
      carrier.fail('moby-e', 'cancelled');
      disk.unreadable = disk
        .all()
        .find((f) => /book\.\d+\.json$/.test(f))!
        .replace(/\d+\.json$/, '');
    });
    phone.connect(server.remote);
    expect(carrier.state().results).toEqual({ 'moby-e': 'cancelled' });
    disk.heal();
    phone.wake();
    await awhile();
    expect(phone.state('moby-e')).toBeNull();
    expect(carrier.state().results).toEqual({});
    expect(carrier.entries()).toEqual([]);
  });

  it('still counts when the sign-in has ended by the time the app is opened', async () => {
    await cancelled();
    phone.connect(null);
    await ended(() => {});
    phone.connect(null);
    carrier.log = [];
    phone.connect(server.remote);
    await awhile();
    expect(phone.state('moby-e')).toBeNull();
    expect(carrier.log).not.toContain('add moby-e');
    expect(carrier.state().results).toEqual({});
  });

  it('is only told to whoever it was', async () => {
    await cancelled();
    carrier.appEnds();
    const other = starts('ahab');
    other.connect(server.remote);
    expect(carrier.state().results).toEqual({});
    other.close();
    phone.connect(server.remote);
    expect(phone.state('moby-e')).toBeNull();
  });

  it('doesn’t count any more when they ask for the book again', async () => {
    disk.full = true;
    carrier.fail('moby-e', 'cancelled');
    disk.heal();
    phone.download(server.books.get('moby')!, 'moby-e');
    await handed('moby-e');
    carrier.work();
    expect(phone.state('moby-e')?.ready).toBe(true);
  });
});

describe('a newer version that was cancelled', () => {
  const audiobook = async () => {
    phone.download(server.audiobook('moby', ['one', 'two']), 'moby-a');
    await handed('moby-a');
    carrier.work();
    carrier.work();
    phone.saw(server.audiobook('moby', ['one', 'two', 'three']));
    await handed('moby-a');
  };
  const ebook = async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
    carrier.work();
    // (Of the same size, so only its tag says so.)
    server.files.set('moby-f', 'Call me Ishmael!');
    await phone.check('moby');
    await handed('moby-e');
  };
  it.each([
    ['an audiobook, in the notification', 'moby-a', audiobook, 'carrier'],
    ['an audiobook, in the app', 'moby-a', audiobook, 'app'],
    ['an ebook, in the notification', 'moby-e', ebook, 'carrier'],
    ['an ebook, in the app', 'moby-e', ebook, 'app'],
  ] as const)('stays away until there is yet another one: %s', async (_, id, begin, where) => {
    await begin();
    if (where === 'app') phone.keepOld(id);
    else carrier.fail(id, 'cancelled');
    for (const again of [1, 2]) {
      await phone.check('moby');
      expect([again, carrier.entries(), phone.state(id)?.coming]).toEqual([again, [], undefined]);
    }
    if (id === 'moby-a') server.audiobook('moby', ['one', 'two', 'three', 'four']);
    else server.files.set('moby-f', 'Call me Ishmael?');
    await phone.check('moby');
    await handed(id);
  });
});

describe('who it is for', () => {
  beforeEach(async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
    carrier.work(4);
  });

  it('stops for good, with the sign-in, when they leave or someone else signs in', () => {
    phone.close();
    expect(carrier.entries()).toEqual([]);
    expect(carrier.headers).toBeNull();
    phone = starts('ahab');
    phone.connect(server.remote);
    expect(phone.books()).toEqual([]);
    expect(carrier.entries()).toEqual([]);
  });

  it('stops when the server doesn’t take the sign-in any more, and keeps what has come', async () => {
    carrier.fail('moby-e', 'ended');
    expect(server.asked).toContain('ended');
    phone.connect(null);
    expect(carrier.headers).toBeNull();
    expect(phone.state('moby-e')?.coming).toMatchObject({ step: 'waiting', done: 4 });
    phone.connect(server.remote);
    await handed('moby-e');
    carrier.work();
    expect(phone.state('moby-e')?.ready).toBe(true);
  });

  it('isn’t held up by someone who isn’t signed in', () => {
    createDownloads({ disk, person: null, why: whyItFailed, carrier }).close();
    expect(carrier.entries()).toHaveLength(1);
  });
});

describe('when it can’t', () => {
  it('fetches the file here if Android doesn’t take it', async () => {
    carrier.answer = 'no';
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    // (The app says to keep it open as long as it does this itself.)
    expect(phone.goesOn).toBe(false);
    await vi.waitFor(() => expect(phone.state('moby-e')?.ready).toBe(true));
    expect(phone.goesOn).toBe(true);
    expect(got()).toEqual(['get moby-f from 0']);
  });

  it('only says the app can be closed once Android has it', async () => {
    expect(phone.goesOn).toBe(true);
    carrier.answer = 'later';
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    expect(phone.goesOn).toBe(false);
    await vi.waitFor(() => expect(carrier.log).toContain('add moby-e'));
    expect(phone.goesOn).toBe(false);
    carrier.answer = 'yes';
    phone.wake();
    await handed('moby-e');
    await vi.waitFor(() => expect(phone.goesOn).toBe(true));
  });

  it('keeps a file that was begun here away from Android until the next start', async () => {
    carrier.answer = 'no';
    server.dropAfter = 4;
    phone.download(server.ebook('ahab', 'Call me Ishmael.'), 'ahab-e');
    await vi.waitFor(() => expect(step('ahab-e')).toBe('waiting'));
    carrier.answer = 'yes';
    server.dropAfter = Infinity;
    carrier.log = [];
    phone.wake();
    await vi.waitFor(() => expect(phone.state('ahab-e')?.ready).toBe(true));
    expect(carrier.log).not.toContain('add ahab-e');
  });

  it('keeps to Wi-Fi with what is fetched here too, also in the middle of a file', async () => {
    carrier.answer = 'no';
    carrier.onWifi = false;
    let letGo = () => {};
    server.hold = new Promise((r) => (letGo = r));
    phone.download(server.ebook('dagg', 'Call me Ishmael.'), 'dagg-e');
    await vi.waitFor(() => expect(got()).toHaveLength(1));
    phone.wifiOnly = true;
    letGo();
    await vi.waitFor(() =>
      expect(phone.state('dagg-e')?.coming).toMatchObject({ step: 'waiting', forWifi: true }),
    );
    phone.wake();
    await new Promise((r) => setTimeout(r, 20));
    expect(got()).toHaveLength(1);
    carrier.onWifi = true;
    phone.wake();
    await vi.waitFor(() => expect(phone.state('dagg-e')?.ready).toBe(true));
  });

  it('says so when it waits on Wi-Fi because the VPN uses mobile data too', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
    phone.wifiOnly = true;
    [carrier.isRunning, carrier.isWaiting, carrier.mixed] = [true, true, true];
    phone.wake();
    expect(phone.state('moby-e')?.coming).toMatchObject({ step: 'waiting', forWifi: true });
    expect(phone.vpnInTheWay).toBe(true);
    phone.wifiOnly = false;
    phone.wake();
    expect(phone.state('moby-e')?.coming?.forWifi).toBeUndefined();
    expect(phone.vpnInTheWay).toBe(false);
  });

  it('has no question left on its way when it tries again', async () => {
    const letGo: (() => void)[] = [];
    const file = server.remote.file.bind(server.remote);
    server.remote.file = async (id) => {
      const answer = await file(id);
      if (id === 'moby-a0') throw offline();
      await new Promise<void>((r) => letGo.push(r));
      return answer;
    };
    phone.download(server.audiobook('moby', ['one', 'two']), 'moby-a');
    await vi.waitFor(() => expect(letGo).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(step('moby-a')).toBe('running');
    letGo[0]!();
    await vi.waitFor(() => expect(step('moby-a')).toBe('waiting'));
    server.remote.file = file;
    phone.wake();
    await handed('moby-a');
  });

  it('waits until the app is on the screen again', async () => {
    carrier.answer = 'later';
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await vi.waitFor(() => expect(step('moby-e')).toBe('waiting'));
    expect(got()).toEqual([]);
    carrier.answer = 'yes';
    phone.wake();
    await handed('moby-e');
  });

  it('asks the server anew when it has another version by now', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
    carrier.work(4);
    server.files.set('moby-f', 'Call me Pip, not');
    carrier.fail('moby-e', 'changed');
    await handed('moby-e');
    carrier.work();
    expect(phone.state('moby-e')?.ready).toBe(true);
    expect(disk.files().filter((f) => f.endsWith('.part'))).toEqual([]);
  });

  it('doesn’t ask without a pause when it never fits', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
    carrier.fail('moby-e', 'changed');
    await handed('moby-e');
    server.asked = [];
    carrier.fail('moby-e', 'changed');
    await new Promise((r) => setTimeout(r, 20));
    expect(server.asked).toEqual([]);
    expect(step('moby-e')).toBe('waiting');
  });

  it('tells Android what is here already, so that both say the same', async () => {
    phone.download(server.audiobook('moby', ['one', 'two!']), 'moby-a');
    await handed('moby-a');
    expect(carrier.entries()[0]).toMatchObject({ had: 0, items: [{ size: 3 }, { size: 4 }] });
    carrier.work();
    carrier.fail('moby-a', 'full');
    phone.download(server.books.get('moby')!, 'moby-a');
    await handed('moby-a');
    expect(carrier.entries()[0]).toMatchObject({ had: 3, items: [{ size: 4 }] });
  });

  it('says that the phone is full, or that it arrived damaged', async () => {
    phone.download(server.ebook('moby', 'Call me Ishmael.'), 'moby-e');
    await handed('moby-e');
    carrier.fail('moby-e', 'full');
    expect(phone.state('moby-e')?.coming?.problem).toMatch('enough space');
    phone.download(server.books.get('moby')!, 'moby-e');
    await handed('moby-e');
    carrier.fail('moby-e', 'damaged');
    expect(phone.state('moby-e')?.coming?.problem).toMatch('damaged');
  });
});
