import { PutHighlightRequest, type Highlight } from '@carrel/shared';
import { expect, it } from 'vite-plus/test';
import {
  ApiError,
  highlightsIn,
  highlightsToDraw,
  placeMoved,
  placeOfHighlight,
  newHighlight,
  saveHighlight,
  type HighlightDraft,
  type HighlightLook,
  type SentHighlight,
} from '../src/index.js';

const now = Date.parse('2026-01-02T00:00:00.000Z');
const id = '00000000-0000-4000-8000-000000000001';
const selected = {
  text: 'The road was long.',
  highlight: {
    locator: { cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:12)' },
    before: 'They said ',
    after: ' They went.',
    fraction: 0.4,
    label: 'Chapter four',
  },
};
const fresh = newHighlight(id, selected, 'pink', id, now);
const saved: Highlight = { ...fresh, note: 'Mine', version: 3 };

const LINE = '\n\n---\n\n';
/** A server that keeps one highlight, joins notes and lets the later colour win, as Carrel's does. */
function world(start: Highlight | null = null) {
  const w = {
    kept: start,
    colorAt: start ? Date.parse(start.changedAt) : 0,
    sent: null as SentHighlight | null,
    bodies: [] as Omit<PutHighlightRequest, 'userId'>[],
    /** What happens to the next change: its answer is lost, it never arrives, or it is refused */
    next: '' as '' | 'lost' | 'offline' | 'refused',
    save: (h: HighlightDraft, look: HighlightLook, at?: number) =>
      saveHighlight(h, look, {
        at,
        sent: w.sent,
        // (Kept as JSON on a phone.)
        keep: (s) => void (w.sent = s && JSON.parse(JSON.stringify(s))),
        put: async (_, body) => {
          const what = w.next;
          w.next = '';
          w.bodies.push(body);
          if (what === 'offline') throw new ApiError(0, 'network', 'Offline');
          if (what === 'refused') throw new ApiError(400, 'bad_request', 'No');
          w.put(body);
          if (what === 'lost' || w.bodies.length === w.loseAt)
            throw new ApiError(0, 'network', 'Offline');
          return w.kept!;
        },
      }),
    /** Which change's answer is lost, counted from 1 */
    loseAt: 0,
    seen: new Set<string>(),
    put(body: Omit<PutHighlightRequest, 'userId'>) {
      if (w.seen.has(body.changeId)) return;
      w.seen.add(body.changeId);
      const { changeId: _, baseVersion, note, color, ...rest } = body;
      const old = w.kept;
      if (old && baseVersion === null) throw new ApiError(409, 'highlight_version', 'Old');
      const joins = old && note !== undefined && note !== old.note && baseVersion! < old.version;
      const at = Date.parse(body.changedAt);
      const newer = color !== undefined && at > w.colorAt;
      if (newer) w.colorAt = at;
      w.kept = {
        ...rest,
        id,
        color: newer ? color : old?.color,
        note: note === undefined ? old?.note : joins ? old.note + LINE + note : note,
        version: (old?.version ?? 0) + 1,
      };
    },
  };
  return w;
}

it('sends a new one whole, as the server takes it', async () => {
  const w = world();
  await w.save(fresh, { color: 'blue', note: null });
  expect(w.bodies[0]).toMatchObject({
    editionId: id,
    text: 'The road was long.',
    before: 'They said ',
    color: 'blue',
    note: null,
    createdAt: '2026-01-02T00:00:00.000Z',
    baseVersion: null,
  });
  expect(PutHighlightRequest.safeParse({ ...w.bodies[0], userId: id }).success).toBe(true);
  expect(w.bodies[0]).not.toHaveProperty('version');
  expect(w.sent).toBeNull();
});

it('sends only what changed, and always a later time', async () => {
  const w = world(saved);
  const ahead = { ...saved, changedAt: '2999-01-01T00:00:00.000Z' };
  await w.save(ahead, { color: 'blue', note: 'Mine' });
  expect(w.bodies[0]).toMatchObject({ color: 'blue', baseVersion: 3, note: undefined });
  expect(w.bodies[0]!.changedAt).toBe('2999-01-01T00:00:00.001Z');
  await w.save(w.kept!, { color: 'blue', note: null });
  expect(w.bodies[1]).toMatchObject({ color: undefined, note: null, baseVersion: 4 });
});

it('says when they made a change that is sent later', async () => {
  const w = world(saved);
  w.next = 'lost';
  await expect(w.save(saved, typed, now + 1000)).rejects.toThrow();
  await w.save(saved, more, now + 2000);
  expect(w.bodies.map((b) => Date.parse(b.changedAt) - now)).toEqual([1000, 1000, 2000]);
});

const typed = { color: 'pink', note: 'Meet Friday' } as const;
const more = { color: 'pink', note: 'Meet Friday at 5' } as const;

it.each(['lost', 'offline'] as const)(
  'repeats a change exactly before a newer one: %s',
  async (next) => {
    for (const h of [saved, fresh]) {
      const w = world(h === fresh ? null : saved);
      w.next = next;
      await expect(w.save(h, typed)).rejects.toThrow('Offline');
      await w.save(h, more);
      expect(w.bodies[1]).toEqual(w.bodies[0]);
      expect(w.bodies[2]!.changeId).not.toBe(w.bodies[0]!.changeId);
      expect(w.kept).toMatchObject(more);
      expect(w.sent).toBeNull();
    }
  },
);

it('repeats only once when nothing else changed, and can go back to what it was', async () => {
  const w = world(saved);
  w.next = 'lost';
  await expect(w.save(saved, typed)).rejects.toThrow();
  await w.save(saved, typed);
  expect(w.bodies).toHaveLength(2);

  const back = world(saved);
  back.next = 'lost';
  await expect(back.save(saved, { color: 'blue', note: 'Not this' })).rejects.toThrow();
  await back.save(saved, { color: 'pink', note: 'Mine' });
  expect(back.kept).toMatchObject({ color: 'pink', note: 'Mine' });
});

it('goes on after a second lost answer', async () => {
  const w = world(saved);
  w.next = 'lost';
  await expect(w.save(saved, typed)).rejects.toThrow();
  w.loseAt = 3;
  await expect(w.save(saved, more)).rejects.toThrow();
  await w.save(saved, { color: 'blue', note: 'Meet Friday at 6' });
  expect(w.bodies[3]).toEqual(w.bodies[2]);
  expect(w.kept).toMatchObject({ color: 'blue', note: 'Meet Friday at 6' });
});

it('loses nothing that another device wrote meanwhile', async () => {
  const w = world(saved);
  w.next = 'lost';
  await expect(w.save(saved, typed)).rejects.toThrow();
  w.kept = { ...w.kept!, note: 'Theirs', version: 5 };
  await w.save(saved, more);
  expect(w.kept?.note).toBe(`Theirs${LINE}Meet Friday at 5`);
});

it('leaves a newer colour of another device alone after a lost answer', async () => {
  for (const [color, wins] of [
    ['pink', 'orange'], // they changed only the note
    ['blue', 'orange'], // theirs is from before
    ['yellow', 'yellow'], // theirs is from after
  ] as const) {
    const w = world(saved);
    w.next = 'lost';
    await expect(w.save(saved, typed, now + 1000)).rejects.toThrow();
    const at = new Date(now + 3000).toISOString();
    w.put({ ...w.bodies[0]!, note: undefined, color: 'orange', changedAt: at, changeId: 'other' });
    await w.save(saved, { ...more, color }, now + (color === 'yellow' ? 4000 : 2000));
    expect(w.kept).toMatchObject({ color: wins, note: more.note });
  }
});

it('puts newer words in the place of the ones that were joined', async () => {
  const w = world(saved);
  w.kept = { ...saved, note: 'Theirs', version: 5 };
  w.next = 'lost';
  await expect(w.save(saved, typed)).rejects.toThrow();
  expect(w.kept?.note).toBe(`Theirs${LINE}Meet Friday`);
  w.loseAt = 3;
  await expect(w.save(saved, more)).rejects.toThrow();
  await w.save(saved, { ...more, note: 'Meet Friday at 6' });
  expect(w.kept?.note).toBe(`Theirs${LINE}Meet Friday at 6`);
  // Without words of their own, those of the other device stay.
  w.next = 'lost';
  const seen = { ...w.kept!, version: 1 };
  await expect(w.save(seen, typed)).rejects.toThrow();
  await w.save(seen, { ...typed, note: null });
  expect(w.kept?.note).toContain('Theirs');
});

it('forgets a change that was refused, or that they have read past', async () => {
  const w = world(saved);
  w.next = 'refused';
  await expect(w.save(saved, typed)).rejects.toThrow('No');
  expect(w.sent).toBeNull();
  w.next = 'offline';
  await expect(w.save(saved, typed)).rejects.toThrow('Offline');
  w.kept = { ...saved, note: 'Theirs', version: 4 };
  await w.save(w.kept, more);
  expect(w.bodies).toHaveLength(3);
  expect(w.kept).toMatchObject(more);
});

it('lists those of one book in its order, and draws the newest on top', () => {
  const at = (name: string, fraction: number, day: number, more = {}): Highlight => ({
    ...saved,
    id: name,
    fraction,
    createdAt: `2026-01-0${day}T00:00:00.000Z`,
    ...more,
  });
  const list = highlightsIn(
    [at('c', 0.5, 1), at('b', 0.2, 3), at('a', 0.2, 2), at('x', 0.1, 1, { editionId: 'e2' })],
    id,
  );
  expect(list.map((h) => h.id)).toEqual(['a', 'b', 'c']);
  expect(highlightsToDraw(list)).toEqual(
    ['c', 'a', 'b'].map((id) => ({ ...saved.locator, id, color: 'pink', note: true })),
  );
});

it('knows where one is in a PDF', () => {
  const pdf = (y: number): Highlight => ({
    ...saved,
    fraction: 0.4,
    locator: { page: 3, areas: [{ x: 0, y, width: 1, height: 0.1 }] },
  });
  expect(highlightsToDraw([pdf(0.5)])[0]).toMatchObject({ page: 3, areas: [{ y: 0.5 }] });
  expect(placeOfHighlight(pdf(0.5))).toEqual({ href: '#page=3&y=0.4500', fraction: 0.4 });
  expect(placeOfHighlight(pdf(0.01)).href).toBe('#page=3&y=0.0000');
  expect(placeOfHighlight(saved)).toEqual(saved.locator);
});

it('looks once for those from an ebook that was deleted, and draws only what has a place', async () => {
  const list: Highlight[] = [
    { ...saved, id: 'here' },
    { ...saved, id: 'found', moved: 'unchecked' },
    { ...saved, id: 'lost', moved: 'unchecked' },
    { ...saved, id: 'known', moved: 'not_found' },
  ];
  expect(highlightsToDraw(list).map((h) => h.id)).toEqual(['here']);
  expect(placeOfHighlight(list[3]!)).toEqual({ fraction: saved.fraction });
  const place = { locator: saved.locator, fraction: 0.5, label: 'x'.repeat(600) };
  const placed = await placeMoved(list, {
    find: async (moved) => moved.map(({ id }) => ({ id, place: id === 'found' ? place : null })),
    save: async (id, place) =>
      place ? { ...saved, id, ...place } : { ...saved, id, moved: 'not_found' },
  });
  expect(placed).toEqual([
    { ...saved, id: 'found', ...place, label: 'x'.repeat(500) },
    { ...saved, id: 'lost', moved: 'not_found' },
  ]);
  const find = () => Promise.reject(new Error('Nothing to look for'));
  expect(await placeMoved(placed, { find, save: find })).toEqual([]);
});
