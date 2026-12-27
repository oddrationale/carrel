import { randomUUID } from 'node:crypto';

import {
  ApiError,
  highlightsToDraw,
  newHighlight,
  type Highlight,
  type HighlightColor,
} from '@carrel/client';
import type { CarrelClient, PlaceHighlightRequest, PutHighlightRequest } from '@carrel/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { folderDisk, type FolderDisk, type Trouble } from './folder-disk';
import { noMarksOrCards, offline } from './phone-server';

// Highlights on Android. What they share with bookmarks is in android-bookmarks.test.ts.

let disk: FolderDisk;
let phone: Phone;
/** What the server has, and what it remembers of each. Null: it was deleted there. */
let server: Map<string, (Highlight & Sync) | null>;
interface Sync {
  noteVersion: number;
  colorAt: number;
  changes: string[];
}
let bodies: PutHighlightRequest[];
/** What happens to the next requests: they never arrive, or the answer to a change gets lost. */
let trouble: null | 'offline' | 'lost' | 'hidden' | 'old server' | 'no places';
/** Called while a change is on its way. */
let meanwhile: (() => void) | null;

const LINE = '\n\n---\n\n';
const answer = ({ noteVersion: _n, colorAt: _c, changes: _s, ...h }: Highlight & Sync) => h;
/** As `highlightEdit` in apps/server/src/services/marks.ts. */
function put(id: string, { userId, changeId, baseVersion, ...body }: PutHighlightRequest) {
  expect(userId).toBe(phone.userId);
  const old = server.get(id);
  if (old === null) throw new ApiError(410, 'deleted', 'Deleted.');
  const at = Date.parse(body.changedAt);
  if (!old) {
    if (baseVersion !== null) throw new ApiError(404, 'not_found', 'Not found.');
    const sync = { noteVersion: 1, colorAt: at, changes: [changeId] };
    server.set(id, { id, ...body, version: 1, ...sync });
  } else if (!old.changes.includes(changeId)) {
    if (baseVersion === null || baseVersion > old.version)
      throw new ApiError(409, 'highlight_version', 'Get the latest.');
    old.changes.push(changeId);
    const before = `${old.color} ${old.note}`;
    if (body.color !== undefined && at > old.colorAt)
      Object.assign(old, { color: body.color, colorAt: at });
    const joins = baseVersion < old.noteVersion;
    const changesNote = body.note !== undefined && body.note !== old.note;
    if (changesNote)
      old.note = joins ? [old.note, body.note].filter(Boolean).join(LINE) : body.note;
    if (before === `${old.color} ${old.note}`) return answer(old);
    old.version++;
    if (changesNote) old.noteVersion = old.version;
    if (body.changedAt > old.changedAt) old.changedAt = body.changedAt;
  }
  return answer(server.get(id)!);
}
const reach = () => {
  if (trouble === 'offline') throw offline();
  if (trouble === 'old server') throw new ApiError(404, 'server_too_old', 'Update.');
};
const client = {
  ...noMarksOrCards,
  libraryCatalog: () => Promise.reject(offline()),
  async highlights() {
    reach();
    const all = [...server.values()].flatMap((h) => (h && trouble !== 'hidden' ? [answer(h)] : []));
    return { tag: null, highlights: structuredClone(all) };
  },
  async putHighlight(id: string, body: PutHighlightRequest) {
    reach();
    bodies.push(structuredClone(body));
    if (trouble === 'hidden') throw new ApiError(404, 'not_found', 'Not found.');
    const saved = put(id, body);
    const now = meanwhile;
    meanwhile = null;
    now?.();
    await Promise.resolve();
    if (trouble === 'lost') throw offline();
    return saved;
  },
  /** As `placeHighlight` in apps/server/src/services/marks.ts. */
  async placeHighlight(id: string, { userId, editionId, place }: PlaceHighlightRequest) {
    reach();
    expect(userId).toBe(phone.userId);
    if (trouble === 'no places') throw new ApiError(404, 'server_too_old', 'Update.');
    const old = server.get(id);
    if (old === null) throw new ApiError(410, 'deleted', 'Deleted.');
    if (old?.editionId !== editionId) throw new ApiError(404, 'not_found', 'Not found.');
    if (place && old.moved) {
      Object.assign(old, place);
      delete old.moved;
    } else if (old.moved) old.moved = 'not_found';
    return structuredClone(answer(old));
  },
  async deleteHighlight(id: string) {
    reach();
    server.set(id, null);
  },
} as unknown as CarrelClient;

function start(userId = 'ishmael') {
  phone = openPhone({ disk, userId, newId: randomUUID });
}
function restart() {
  phone.close();
  start();
}
const connect = (to: typeof trouble = null) => {
  trouble = to;
  phone.connect({ client, url: 'http://carrel.test', remote: { url: '', headers: {} } as never });
  return phone.highlights.sync();
};
const add = (id: string, note: string | null = null, color: HighlightColor = 'yellow') => {
  const locator = { cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:12)' };
  const highlight = { locator, before: '', after: '', fraction: 0.1, label: 'Loomings' };
  const h = newHighlight('moby', { text: 'Call me', highlight }, color, id, Date.now());
  phone.highlights.save(h, { color, note });
};
const mine = (id = 'a') => phone.highlights.all.find((h) => h.id === id)!;
/** They open it and save this. */
const edit = (note: string | null, color?: HighlightColor, seen = mine()) =>
  phone.highlights.save(seen, { color: color ?? seen.color!, note });
/** On another device, which had the latest. */
const elsewhere = (note: string | null, color?: HighlightColor) => {
  const { id, version, ...h } = answer(server.get('a')!);
  const change = { ...h, note, color: color ?? h.color, changedAt: new Date().toISOString() };
  put(id, { ...change, userId: 'ishmael', changeId: randomUUID(), baseVersion: version });
};
const here = () => phone.highlights.all.map((h) => `${h.color} ${h.note}`);
const there = () => [...server.values()].flatMap((h) => (h ? [`${h.color} ${h.note}`] : []));

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-26T10:00:00Z') });
  vi.stubGlobal('crypto', undefined); // as in the app
  disk = folderDisk();
  server = new Map();
  bodies = [];
  trouble = null;
  meanwhile = null;
  start();
});
afterEach(() => {
  phone.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  disk.end();
});

it('keeps one made offline over a restart, and sends it once with its note', async () => {
  add('a', 'Who?', 'pink');
  await connect('offline');
  restart();
  expect([here(), phone.highlights.unsent]).toEqual([['pink Who?'], 1]);
  await connect();
  expect([here(), there(), phone.highlights.unsent]).toEqual([['pink Who?'], ['pink Who?'], 0]);
  await phone.highlights.sync();
  expect(bodies).toHaveLength(1);
  expect(JSON.stringify(bodies)).not.toContain('unsent');
});

it.each([false, true])(
  'repeats a change without an answer exactly, then sends the newer words (again: %s)',
  async (known) => {
    add('a', known ? 'Before' : 'Meet Friday');
    if (known) {
      await connect();
      edit('Meet Friday');
      bodies = [];
    }
    await connect('lost');
    restart();
    edit('Meet Friday at 5');
    await connect('lost');
    edit('Meet Friday at 6', 'blue');
    restart();
    await connect();
    expect(bodies[1]).toEqual(bodies[0]);
    expect([here(), there()]).toEqual([['blue Meet Friday at 6'], ['blue Meet Friday at 6']]);
    expect(phone.highlights.unsent).toBe(0);
  },
);

it('words written while a change is sent go right after it, once', async () => {
  add('a', 'One');
  meanwhile = () => {
    edit('One two');
    meanwhile = () => edit('One two three');
  };
  await connect();
  expect([here(), there(), phone.highlights.unsent]).toEqual([
    ['yellow One two three'],
    ['yellow One two three'],
    0,
  ]);
});

it('one deleted while it is sent stays deleted, and Undo brings it back as another', async () => {
  add('a', 'One');
  await connect();
  const seen = mine();
  meanwhile = () => phone.highlights.remove('a');
  edit('Two');
  await phone.highlights.sync();
  expect([here(), there(), phone.highlights.unsent]).toEqual([[], [], 0]);
  phone.highlights.save({ ...seen, id: 'b', version: null }, { color: 'yellow', note: 'One' });
  await phone.highlights.sync();
  expect([here(), there()]).toEqual([['yellow One'], ['yellow One']]);
});

it('joins notes from two devices, and the later colour counts, not the one sent later', async () => {
  add('a', 'Old');
  await connect();
  trouble = 'offline';
  await vi.advanceTimersByTimeAsync(60_000);
  edit('Mine', 'pink');
  await vi.advanceTimersByTimeAsync(60_000);
  elsewhere('Theirs', 'blue');
  await vi.advanceTimersByTimeAsync(60_000);
  await connect();
  const joined = [`blue Theirs${LINE}Mine`];
  expect([here(), there()]).toEqual([joined, joined]);
  // They tidy it up.
  edit('Both');
  await phone.highlights.sync();
  expect(there()).toEqual(['blue Both']);
});

it('a lost answer brings back no old colour, and no words twice', async () => {
  add('a', 'Old', 'pink');
  await connect();
  const minute = () => vi.advanceTimersByTimeAsync(60_000);
  trouble = 'offline';
  edit('Mine');
  elsewhere('Theirs');
  await connect('lost');
  await minute();
  edit('Mine too');
  await minute();
  elsewhere(server.get('a')!.note!, 'blue');
  await minute();
  await connect();
  const joined = [`blue Theirs${LINE}Mine too`];
  expect([here(), there()]).toEqual([joined, joined]);
});

it('a colour alone leaves the note of another device alone', async () => {
  add('a', 'Old');
  await connect();
  trouble = 'offline';
  edit('Old', 'pink');
  elsewhere('Theirs');
  await connect();
  expect(there()).toEqual(['pink Theirs']);
});

it('loses nothing when it was sent, or changed elsewhere, while they were writing', async () => {
  add('a', 'One');
  let seen = mine(); // Not sent yet.
  await connect();
  edit('One two', undefined, seen);
  await phone.highlights.sync();
  expect(there()).toEqual(['yellow One two']);
  seen = mine();
  elsewhere('Theirs');
  await phone.highlights.sync();
  edit('One two three', undefined, seen);
  await phone.highlights.sync();
  expect(there()).toEqual([`yellow Theirs${LINE}One two three`]);
});

it('waits while the book isn’t shared, also after an answer was lost', async () => {
  add('a', 'One');
  await connect('lost');
  edit('One two');
  await connect('hidden');
  expect([here(), phone.highlights.unsent]).toEqual([['yellow One two'], 1]);
  await connect();
  expect([there(), phone.highlights.unsent]).toEqual([['yellow One two'], 0]);
});

it('one that was deleted elsewhere goes here too', async () => {
  add('a', 'One');
  await connect();
  trouble = 'offline';
  edit('Two');
  server.set('a', null);
  await connect();
  expect([here(), phone.highlights.unsent]).toEqual([[], 0]);
});

/** The ebook that `a` was in is deleted, and the phone knows. */
const move = async (editionId = 'moby-2') => {
  Object.assign(server.get('a')!, { editionId, moved: 'unchecked' });
  await connect();
};
const place = { locator: { cfi: 'epubcfi(/6/8!/4/2,/1:0,/1:7)' }, fraction: 0.3, label: 'One' };
const drawn = () =>
  highlightsToDraw(phone.highlights.all as Highlight[]).map((h) => 'cfi' in h && h.cfi);

it('draws one that moved where it was found, also offline, and tells the server later', async () => {
  add('a', 'Who?');
  await connect();
  await move();
  expect(drawn()).toEqual([]);
  await connect('offline');
  phone.highlights.found('moby-2', [{ id: 'a', place }]);
  // (It is not something they would lose by signing out. Deleting it is.)
  expect([drawn(), phone.highlights.unsent]).toEqual([[place.locator.cfi], 0]);
  restart();
  await connect('offline');
  expect(drawn()).toEqual([place.locator.cfi]);
  const { version } = server.get('a')!;
  await connect();
  expect(server.get('a')).toMatchObject({ ...place, note: 'Who?', version });
  expect(server.get('a')!.moved).toBeUndefined();
  expect([drawn(), phone.highlights.unsent]).toEqual([[place.locator.cfi], 0]);
  expect(JSON.stringify(bodies)).not.toContain('placed');
});

it('keeps a place and a note that were both made offline, whichever came first', async () => {
  add('a', 'One');
  await connect();
  await move();
  const seen = mine();
  await connect('offline');
  edit('One two');
  phone.highlights.found('moby-2', [{ id: 'a', place }]);
  edit('One two three', 'pink', seen);
  expect([here(), drawn()]).toEqual([['pink One two three'], [place.locator.cfi]]);
  restart();
  await connect();
  expect(server.get('a')).toMatchObject({ ...place, note: 'One two three', color: 'pink' });
  expect([drawn(), phone.highlights.unsent]).toEqual([[place.locator.cfi], 0]);
});

it('finding a place doesn’t make their colour newer than one from elsewhere', async () => {
  const minute = () => vi.advanceTimersByTimeAsync(60_000);
  add('first');
  add('a');
  await connect();
  await move();
  trouble = 'offline';
  edit('Waits', undefined, mine('first')); // So the next one isn't written down as sent.
  edit(null, 'pink');
  await minute();
  elsewhere(null, 'blue');
  await minute();
  phone.highlights.found('moby-2', [{ id: 'a', place }]);
  expect(phone.highlights.unsent).toBe(2);
  await connect();
  expect(server.get('a')).toMatchObject({ ...place, color: 'blue' });
  await connect('offline');
  await move();
  await connect('offline');
  phone.highlights.found('moby-2', [{ id: 'a', place }]);
  phone.highlights.remove('a');
  expect(phone.highlights.unsent).toBe(1);
});

it('says which text isn’t in the book, unless another device found it', async () => {
  add('a');
  await connect();
  await move();
  await connect('offline');
  phone.highlights.found('moby-2', [{ id: 'a', place: null }]);
  expect([mine().moved, drawn()]).toEqual(['not_found', []]);
  await connect();
  expect([mine().moved, server.get('a')!.moved]).toEqual(['not_found', 'not_found']);
  await move();
  await connect('offline');
  phone.highlights.found('moby-2', [{ id: 'a', place: null }]);
  Object.assign(server.get('a')!, place, { moved: undefined });
  await connect();
  expect(drawn()).toEqual([place.locator.cfi]);
});

it('drops a place that no longer fits, and holds up nothing else', async () => {
  add('a', 'One');
  await connect();
  for (const why of ['moved again', 'no places', 'deleted'] as const) {
    await move();
    trouble = 'offline';
    phone.highlights.found('moby-2', [{ id: 'a', place }]);
    add(why);
    if (why === 'moved again') server.get('a')!.editionId = 'moby-3';
    if (why === 'deleted') server.set('a', null);
    await connect(why === 'no places' ? why : null);
    expect(server.has(why), why).toBe(true);
    expect(phone.highlights.unsent, why).toBe(0);
    // (It is looked for again the next time.)
    expect(mine()?.moved, why).toBe(why === 'deleted' ? undefined : 'unchecked');
  }
  expect(mine()).toBeUndefined();
});

it('a server from before highlights is left alone, and gets them once it is new', async () => {
  add('a');
  const asked = vi.spyOn(client, 'putHighlight');
  await connect('old server');
  await vi.advanceTimersByTimeAsync(300_000);
  expect(asked).toHaveBeenCalledTimes(1);
  expect([here(), phone.highlights.unsent]).toEqual([['yellow null'], 1]);
  asked.mockRestore();
  await connect();
  expect(there()).toEqual(['yellow null']);
});

it('has a table of its own, beside what an older app left, and goes at sign-out', () => {
  phone.close();
  const old = disk.openDb('own/ishmael.db');
  old.run('create table bookmarks (id text primary key, body text not null, waits text)');
  old.run('create table cards (body text not null)');
  old.run('create table answers (id text primary key, body text not null, waits text)');
  old.run('insert into bookmarks values (?, ?, ?)', 'b', '{"id":"b","fraction":0}', 'save');
  old.run('pragma user_version = 3');
  old.close();
  start();
  add('a');
  expect([phone.bookmarks.unsent, phone.highlights.unsent]).toEqual([1, 1]);
  phone.close();
  // (All that an older app would look at, once the update was taken back.)
  const db = disk.openDb('own/ishmael.db');
  expect(db.all('select id from bookmarks')).toEqual([{ id: 'b' }]);
  db.close();
  start('ahab');
  expect([here(), phone.highlights.unsent]).toEqual([[], 0]);
  restart();
  expect(phone.signOut()).toBe(true);
  expect(disk.list('own')).toEqual([]);
});

it('a full phone, or an app that ends, loses no words and says none twice', async () => {
  const kinds: Trouble[] = ['fails', 'ends', 'full'];
  for (const kind of kinds)
    for (let n = 1; ; n++) {
      phone.close();
      disk.end();
      disk = folderDisk();
      server.clear();
      start();
      add('a', 'One');
      await connect('lost');
      trouble = null;
      disk.troubleAt(kind, n);
      let last = 'One';
      try {
        edit('One two');
        last = 'One two';
      } catch {
        // They are told, and what was there stays.
      }
      await phone.highlights.sync();
      const { hit } = disk;
      phone.close();
      disk.restart();
      disk.heal();
      start();
      const at = `${kind} at ${n} (${hit})`;
      expect(here(), at).toEqual([`yellow ${last}`]);
      await connect();
      expect([here(), there()], at).toEqual([[`yellow ${last}`], [`yellow ${last}`]]);
      expect(phone.highlights.unsent, at).toBe(0);
      if (!hit) break;
    }
});
