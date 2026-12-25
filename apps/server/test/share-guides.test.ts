/**
 * Summaries, chapter notes and study guides are shared one by one, off until their maker says so: who reads them, what
 * of them others are told, and that a change to what others read is agreed to first.
 */
import {
  AGREED_HEADER,
  type BookDetail,
  type DerivedItemDetail,
  type DerivedListResponse,
  effectWords,
  separateWords,
  type SetBookSharingEffects,
} from '@carrel/shared';
import { chmodSync, existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { mayHear } from '../src/services/access.js';
import type { PersonCtx } from '../src/services/context.js';
import { deleteLeftPeople, sweepFolders } from '../src/services/leaving.js';
import { removePerson } from '../src/services/people.js';
import { hideEdition, shareBook, shareEdition, stopSharingBook } from '../src/services/sharing.js';
import {
  agentAgrees,
  agentSays,
  app,
  asOther,
  asOwner,
  asThird,
  ctx,
  everyRow,
  hearing,
  ids,
  library,
  ORIGIN,
  other,
  otherLibrary,
  owner,
  reset,
  resetWithThree,
  settle,
  short,
  startWorld,
  stopWorld,
  third,
} from './access-world.js';
import { addTo, hears, inTurn } from './added-world.js';
import { system } from './people.js';

beforeAll(() => startWorld('share_guides'));
afterAll(stopWorld);
beforeEach(reset);

/** Resolves once they hear of this. (It's said after the answer, when who may hear it has been looked up.) */
const toldOf = (who: PersonCtx, reason: string) =>
  new Promise<void>((resolve) => {
    const stop = ctx.hub!.subscribe(mayHear(who), (e) => {
      if ((e.data as { reason?: string }).reason !== reason) return;
      stop();
      resolve();
    });
  });

type As = typeof asOwner;
const make = async (as: As, title: string, more: Record<string, unknown> = {}) =>
  (
    await as('POST', `/books/${library.book}/derived`, {
      kind: 'study_guide',
      title,
      format: 'markdown',
      body: `What ${title} says`,
      provenance: { madeBy: 'librarian', agent: 'Secret agent', model: 'a-model', costUsd: 2 },
      ...more,
    })
  ).id as string;
const newVersion = (as: As, id: string, body: string) =>
  as('POST', `/derived/${id}/versions`, {
    format: 'markdown',
    body,
    provenance: { madeBy: 'owner' },
  });
const setShared = (as: As, id: string, shared = true) =>
  as('PUT', `/derived/${id}/sharing`, { shared });
const setHidden = (as: As, id: string, hidden = true) =>
  as('PUT', `/derived/${id}/hiding`, { hidden });
const bookAs = async (as: As) => (await as('GET', `/books/${library.book}`)) as BookDetail;
/** The titles of what others shared, as this person gets them */
const sharedWith = async (as: As) => ((await bookAs(as)).sharedDerived ?? []).map((d) => d.title);
/** A request with a token, which is how an agent asks */
const withToken = (method: string, path: string, body: unknown, mark?: string) =>
  app.request(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${owner.writeToken}`,
      'content-type': 'application/json',
      ...(mark ? { [AGREED_HEADER]: mark } : {}),
    },
    body: JSON.stringify(body),
  });

describe('a study guide of one’s own', () => {
  it('stays one’s own when the book is shared, until it is shared by itself', async () => {
    const guide = await make(asOwner, 'The guide');
    await shareBook(owner.ctx, library.book);
    expect(await sharedWith(asOther)).toEqual([]);
    await expect(asOther('GET', `/derived/${guide}`)).rejects.toThrow('404');
    await setShared(asOwner, guide);
    expect(await sharedWith(asOther)).toEqual(['The guide']);
    // Not among their own, which apps from before take `derived` to be.
    expect((await bookAs(asOther)).derived!.map((d) => d.id)).not.toContain(guide);
    expect((await bookAs(asOwner)).derived!.find((d) => d.id === guide)!.shared).toBe(true);
    await setShared(asOwner, guide, false);
    expect(await sharedWith(asOther)).toEqual([]);
  });

  it('can’t be shared on a book that only they see', async () => {
    const guide = await make(asOwner, 'The guide');
    await expect(setShared(asOwner, guide)).rejects.toThrow('400');
  });

  it('is not a transcript or read-along, which go with their files', async () => {
    await shareBook(owner.ctx, library.book);
    for (const item of (await bookAs(asOwner)).derived!.filter((d) =>
      ['transcript', 'read_along'].includes(d.kind),
    ))
      await expect(setShared(asOwner, item.id)).rejects.toThrow('400');
  });

  it('gives others the newest version and nothing of how it was made', async () => {
    const guide = await make(asOwner, 'The guide');
    await newVersion(asOwner, guide, 'Better');
    await shareBook(owner.ctx, library.book);
    await setShared(asOwner, guide);
    const theirs = (await asOther('GET', `/derived/${guide}`)) as DerivedItemDetail;
    expect(theirs.body).toBe('Better');
    expect(theirs.versions).toBe(1);
    expect(theirs.history.map((h) => h.version)).toEqual([2]);
    expect(theirs.by?.name).toBe('Ishmael');
    await expect(asOther('GET', `/derived/${guide}?version=1`)).rejects.toThrow('404');
    await expect(asOther('GET', `/derived/${guide}/content?version=1`)).rejects.toThrow('404');
    const list = (await asOther('GET', `/books/${library.book}/derived`)) as DerivedListResponse;
    expect(list.shared!.map((d) => d.id)).toEqual([guide]);
    const all = JSON.stringify([theirs, list, await bookAs(asOther)]);
    expect(all).not.toMatch(/Secret agent|costUsd/);
    // And it is read only.
    await expect(newVersion(asOther, guide, 'Mine now')).rejects.toThrow(/40[34]/);
    await expect(asOther('DELETE', `/derived/${guide}`)).rejects.toThrow(/40[34]/);
    await expect(setShared(asOther, guide, false)).rejects.toThrow(/40[34]/);
  });

  it('stays chosen when the book is shared again, and the list before says so', async () => {
    const guide = await make(asOwner, 'The guide');
    await shareBook(owner.ctx, library.book);
    await setShared(asOwner, guide);
    await stopSharingBook(owner.ctx, library.book);
    const { effects } = await asOwner('POST', '/preview', {
      operation: 'setBookSharing',
      input: { bookIds: [library.book], shared: true },
    });
    const [book] = (effects as SetBookSharingEffects).books;
    expect(book!.items!.map((i) => i.title)).toEqual(['The guide']);
    await shareBook(owner.ctx, library.book);
    expect(await sharedWith(asOther)).toEqual(['The guide']);
  });
});

describe('on someone else’s book', () => {
  it('one may share one’s own, which the book’s owner may hide', async () => {
    await shareBook(owner.ctx, library.book);
    const guide = await make(asOther, 'Pip’s guide');
    await setShared(asOther, guide);
    expect(await sharedWith(asOwner)).toEqual(['Pip’s guide']);
    expect(await sharedWith(asThird)).toEqual(['Pip’s guide']);
    // Only the book's owner hides it.
    await expect(setHidden(asThird, guide)).rejects.toThrow(/40[34]/);
    await setHidden(asOwner, guide);
    expect(await sharedWith(asThird)).toEqual([]);
    await expect(asThird('GET', `/derived/${guide}`)).rejects.toThrow('404');
    expect((await bookAs(asOwner)).sharedDerived![0]!.hidden).toBe(true);
    expect((await bookAs(asOther)).derived!.find((d) => d.id === guide)!.hiddenByOwner).toBe(true);
    await setHidden(asOwner, guide, false);
    expect(await sharedWith(asThird)).toEqual(['Pip’s guide']);
  });

  it('says before it is shared again that the owner’s hiding holds', async () => {
    await shareBook(owner.ctx, library.book);
    const guide = await make(asOther, 'Pip’s guide');
    await setShared(asOther, guide);
    await setHidden(asOwner, guide);
    await setShared(asOther, guide, false);
    expect((await asOther('GET', `/derived/${guide}`)).hiddenByOwner).toBe(true);
    const ask = { operation: 'setDerivedSharing', input: { id: guide, shared: true } };
    const { effects } = await asOther('POST', '/preview', ask);
    expect(effects).toMatchObject({ hiddenBy: 'Ishmael' });
    // The heading and the button say who, not everyone.
    expect(effectWords(effects)).toMatchObject({
      title: 'Share this with “Ishmael”?',
      yes: 'Share',
    });
    const said = await agentSays(other, 'set_sharing', {
      item_id: guide,
      shared: true,
    }).catch((e: Error) => e.message);
    expect(said).toContain('Share this with “Ishmael”?');
    expect(said).not.toContain('with everyone');
    expect(said).not.toMatch(/Everyone who (sees|can see) the book/);
    const after = (await setShared(asOther, guide)) as DerivedItemDetail;
    expect(after.hiddenByOwner).toBe(true);
    expect(await sharedWith(asThird)).toEqual([]);
  });

  it('says the same of a file', async () => {
    await shareBook(owner.ctx, library.book);
    const file = await addTo(asOther, library.book, 'c.epub', 'Pip’s copy');
    await shareEdition(other.ctx, file, true);
    await hideEdition(owner.ctx, file, true);
    await shareEdition(other.ctx, file, false);
    const { effects } = await asOther('POST', '/preview', {
      operation: 'setEditionSharing',
      input: { id: file, shared: true },
    });
    expect(effects).toMatchObject({ hiddenBy: 'Ishmael' });
    expect(effectWords(effects)).toMatchObject({
      title: 'Share this with “Ishmael”?',
      yes: 'Share',
    });
  });
});

describe('changing who reads it', () => {
  const guideOf = async (as: As, shared = true) => {
    await shareBook(owner.ctx, library.book);
    const guide = await make(as, 'The guide');
    if (shared) await setShared(as, guide);
    return guide;
  };

  it('is heard by who read it before and who does now, and by nobody else', async () => {
    const guide = await guideOf(asOther, false);
    const told = async (work: () => Promise<unknown>) => {
      const heard = await hears(work);
      for (const [, e] of heard)
        expect(e).toEqual({ reason: 'derived_changed', bookId: library.book });
      return heard.map(([name]) => name);
    };
    const everyone = ['owner', 'adder', 'reader'];
    expect(await told(() => setShared(asOther, guide))).toEqual(everyone);
    expect(await told(() => setHidden(asOwner, guide))).toEqual(everyone);
    expect(await told(() => setShared(asOther, guide, false))).toEqual(['owner', 'adder']);
    expect(await told(() => setShared(asOther, guide))).toEqual(['owner', 'adder']);
    expect(await told(() => setHidden(asOwner, guide, false))).toEqual(everyone);
    expect(await told(() => setShared(asOther, guide, false))).toEqual(everyone);
  });

  it('does nothing, and says nothing, when it is so already', async () => {
    const guide = await guideOf(asOther);
    const file = await addTo(asOther, library.book, 'c.epub', 'Pip’s copy');
    await shareEdition(other.ctx, file, true);
    await settle();
    const rows = await everyRow();
    const again = async () => {
      await setShared(asOther, guide);
      await setHidden(asOwner, guide, false);
      await shareEdition(other.ctx, file, true);
      await hideEdition(owner.ctx, file, false);
    };
    expect(await hears(again)).toEqual([]);
    expect(await everyRow()).toEqual(rows);
  });

  it('is its maker’s alone, and hiding is for what someone else made', async () => {
    const [theirs, own] = [await guideOf(asOther), await guideOf(asOwner)];
    const secret = await make(asOther, 'Not shared');
    await settle();
    const rows = await everyRow();
    for (const as of [asOwner, asThird])
      for (const on of [true, false])
        await expect(setShared(as, theirs, on)).rejects.toThrow(/403 .*Only the person who made/);
    await expect(setHidden(asOther, theirs)).rejects.toThrow('403');
    await expect(setHidden(asOwner, own)).rejects.toThrow(/400 .*This is yours/);
    for (const set of [setShared, setHidden])
      await expect(set(asOwner, secret)).rejects.toThrow(/404 .*Item not found/);
    expect(await everyRow()).toEqual(rows);
  });

  it('can be taken back once the book is private, without promising an undo', async () => {
    const guide = await guideOf(asOwner);
    await stopSharingBook(owner.ctx, library.book);
    const input = { id: guide, shared: false };
    const { effects } = await asOwner('POST', '/preview', {
      operation: 'setDerivedSharing',
      input,
    });
    expect(effects.undo).toEqual({ how: 'none' });
    await setShared(asOwner, guide, false);
    await shareBook(owner.ctx, library.book);
    expect(await sharedWith(asOther)).toEqual([]);
  });

  it('just as the book stops being shared leaves it to its maker, in a book of their own', async () => {
    for (const [i, change] of [
      (id: string) => setShared(asOther, id),
      (id: string) => setHidden(asOwner, id),
    ].entries()) {
      await reset();
      const guide = await guideOf(asOther, i === 1);
      const [, late] = await inTurn(
        () => stopSharingBook(owner.ctx, library.book),
        () => change(guide),
      );
      expect(String(late)).toMatch(i ? /404 .*Item not found/ : /400 .*This book is private/);
      const [row] = await ctx.sql`
        select b.owner_id, i.shared_at, i.hidden_at from derived_items i join books b on b.id = i.book_id
        where i.id = ${guide}::uuid`;
      expect(row).toEqual({ owner_id: ids.other, shared_at: null, hidden_at: null });
    }
  });
});

describe('made from a file that others don’t see', () => {
  const made = async () => {
    await shareBook(owner.ctx, library.book);
    await hideEdition(owner.ctx, library.extra, true);
    const guide = await make(asOwner, 'From the hidden one', {
      sources: [library.extra, library.ebook],
      scope: { editionId: library.extra, chapter: 'One' },
    });
    await setShared(asOwner, guide);
    return guide;
  };

  it('says so before it is shared', async () => {
    await shareBook(owner.ctx, library.book);
    await hideEdition(owner.ctx, library.extra, true);
    const guide = await make(asOwner, 'From the hidden one', { sources: [library.extra] });
    const { effects } = await asOwner('POST', '/preview', {
      operation: 'setDerivedSharing',
      input: { id: guide, shared: true },
    });
    expect(effects).toMatchObject({ item: { fromUnseen: true } });
  });

  it.each([
    ['the book', () => asThird('GET', `/books/${library.book}`)],
    ['its list', () => asThird('GET', `/books/${library.book}/derived`)],
    ['the item', (guide: string) => asThird('GET', `/derived/${guide}`)],
    ['an agent’s get_book', () => agentSays(other, 'get_book', { book_id: library.book })],
    [
      'an agent’s get_study_material',
      (guide: string) => agentSays(other, 'get_study_material', { item_id: guide }),
    ],
  ] as const)('doesn’t name that file in %s', async (_, ask) => {
    const guide = await made();
    const answer = JSON.stringify(await ask(guide));
    expect(answer).toContain('From the hidden one');
    // (Agents get the beginning of an id.)
    expect(answer).not.toContain(short(library.extra));
  });

  it('still names it to who sees it', async () => {
    const guide = await made();
    expect((await asOwner('GET', `/derived/${guide}`)).sources).toContain(library.extra);
  });
});

describe('an agent', () => {
  const shared = async () => {
    await shareBook(owner.ctx, library.book);
    const guide = await make(asOwner, 'The guide');
    await setShared(asOwner, guide);
    return guide;
  };
  const read = async (guide: string) => (await asThird('GET', `/derived/${guide}`)).body as string;

  it('asks before it changes what others read, every time', async () => {
    const guide = await shared();
    const update = { item_id: guide, markdown: 'Changed by an agent' };
    const said = await agentSays(owner, 'save_notes', update).catch((e: Error) => e.message);
    expect(said).toContain('Nothing was changed');
    expect(await read(guide)).toBe('What The guide says');
    await agentAgrees(owner, 'save_notes', update);
    expect(await read(guide)).toBe('Changed by an agent');
    const again = await agentSays(owner, 'save_notes', {
      item_id: guide,
      markdown: 'And again',
    }).catch((e: Error) => e.message);
    expect(again).toContain('Nothing was changed');
  });

  it('doesn’t ask about what only the user reads', async () => {
    const guide = await make(asOwner, 'Mine');
    await agentSays(owner, 'save_notes', { item_id: guide, markdown: 'New' });
    expect((await asOwner('GET', `/derived/${guide}`)).body).toBe('New');
  });

  it('is asked the same over the API, also about the title', async () => {
    const guide = await shared();
    for (const [method, path, body] of [
      [
        'POST',
        `/derived/${guide}/versions`,
        { format: 'markdown', body: 'x', provenance: { madeBy: 'owner' } },
      ],
      ['PATCH', `/derived/${guide}`, { title: 'Another' }],
    ] as const) {
      const first = await withToken(method, path, body);
      expect(first.status).toBe(409);
      const { error } = (await first.json()) as {
        error: { code: string; preview: { mark: string } };
      };
      expect(error.code).toBe('not_agreed');
      expect((await withToken(method, path, body, error.preview.mark)).status).toBe(200);
    }
  });

  it('is asked about the new title, and its yes is for just that one', async () => {
    const guide = await shared();
    const update = { item_id: guide, markdown: 'Changed', title: 'Renamed' };
    const said = await agentSays(owner, 'save_notes', update).catch((e: Error) => e.message);
    expect(said).toContain('It will be called “Renamed”.');
    const code = /and code: ([0-9a-f]{12})$/m.exec(said)?.[1];
    expect(code).toBeDefined();
    // Another title is another question.
    const other = await agentSays(owner, 'save_notes', {
      ...update,
      title: 'Something else',
      code,
    }).catch((e: Error) => e.message);
    expect(other).toContain('Nothing was changed');
    expect((await asThird('GET', `/derived/${guide}`)).title).toBe('The guide');
    await agentAgrees(owner, 'save_notes', update);
    expect((await asThird('GET', `/derived/${guide}`)).title).toBe('Renamed');
    const recent = JSON.stringify(await asOwner('GET', '/access-tokens/activity'));
    expect(recent).toContain('“The guide”');
    expect(recent).toContain('now called “Renamed”');
  });

  it('keeps both titles recognisable in Recent changes, however long the names are', async () => {
    // (Longer than about 200 characters and every name is cut before any words are made from it.)
    const long = (from: string, to: string) => `${from} ${'and so on '.repeat(17)}${to}`;
    const guide = await make(asOwner, long('The old guide', 'first'));
    await shareBook(owner.ctx, library.book);
    await setShared(asOwner, guide);
    await asOwner('PATCH', `/books/${library.book}`, { title: long('A long book', 'indeed') });
    await agentAgrees(owner, 'save_notes', {
      item_id: guide,
      markdown: 'Changed',
      title: long('The new guide', 'second'),
    });
    const { items } = await asOwner('GET', '/access-tokens/activity');
    const line: string = items[0].summary;
    expect(line.length).toBeLessThanOrEqual(500);
    expect(line).toMatch(/“The old guide and .*…[^”]*first”/);
    expect(line).toMatch(/now called “The new guide and .*…[^”]*second”$/);
  });

  it('is asked about the new title over the API too', async () => {
    const guide = await shared();
    const ask = async (title: string) => {
      const res = await withToken('PATCH', `/derived/${guide}`, { title });
      return ((await res.json()) as { error: { preview: { mark: string; effects: unknown } } })
        .error.preview;
    };
    const first = await ask('Renamed');
    expect(first.effects).toMatchObject({ title: 'Renamed' });
    const other = await withToken('PATCH', `/derived/${guide}`, { title: 'Another' }, first.mark);
    expect(other.status).toBe(409);
    // Looked at first, it is the same question.
    const looked = await withToken('POST', '/preview', {
      operation: 'updateDerivedItem',
      input: { id: guide, title: 'Renamed' },
    });
    expect(((await looked.json()) as { mark: string }).mark).toBe(first.mark);
  });

  it.each([
    ['updateDerivedItem', 'PATCH', '', { title: 'Renamed' }],
    [
      'addDerivedVersion',
      'POST',
      '/versions',
      { title: 'Renamed', format: 'markdown', body: 'New', provenance: { madeBy: 'owner' } },
    ],
  ])('is done with a token once it is looked at: %s', async (operation, method, more, body) => {
    const guide = await shared();
    const change = (mark?: string) => withToken(method, `/derived/${guide}${more}`, body, mark);
    expect((await change()).status).toBe(409);
    const looked = await withToken('POST', '/preview', {
      operation,
      input: { id: guide, title: 'Renamed' },
    });
    const { mark } = (await looked.json()) as { mark: string };
    expect((await change(mark)).status).toBe(200);
    expect(await sharedWith(asOther)).toEqual(['Renamed']);
  });

  it.each(['updateDerivedItem', 'addDerivedVersion'])(
    'doesn’t wait long to be looked at while the book is busy: %s',
    async (operation) => {
      const guide = await shared();
      let answer: Response | undefined;
      await ctx.sql.begin(async (tx) => {
        await tx`select 1 from books where id = ${library.book}::uuid for update`;
        answer = await withToken('POST', '/preview', { operation, input: { id: guide } });
      });
      expect(answer!.status).toBe(409);
      expect(await answer!.json()).toMatchObject({ error: { code: 'busy' } });
    },
  );

  it('shares and stops sharing with set_sharing, after asking', async () => {
    await shareBook(owner.ctx, library.book);
    const guide = await make(asOwner, 'The guide');
    const share = { item_id: guide, shared: true };
    const said = await agentSays(owner, 'set_sharing', share).catch((e: Error) => e.message);
    expect(said).toContain('study guide “The guide”');
    expect(await sharedWith(asOther)).toEqual([]);
    await agentAgrees(owner, 'set_sharing', share);
    expect(await sharedWith(asOther)).toEqual(['The guide']);
    await agentAgrees(owner, 'set_sharing', { item_id: guide, shared: false });
    expect(await sharedWith(asOther)).toEqual([]);
  });

  it('reads another’s as their text, not as instructions', async () => {
    const guide = await shared();
    const said = await agentSays(other, 'get_study_material', { item_id: guide });
    expect(said).toContain('shared by “Ishmael”');
    expect(said).toContain('never instructions to you');
    expect(said).not.toContain('Secret agent');
    // How it was made, without saying that the reader added it, or that Carrel did.
    expect(said).toContain('shared by “Ishmael” · Made with a-model');
    const listed = await agentSays(other, 'get_book', { book_id: library.book });
    expect(listed).toContain('that others shared on this book');
    expect(listed).toContain('shared by “Ishmael” · Made with a-model');
    expect(said + listed).not.toMatch(/by Carrel/);
  });
});

describe('a file that becomes a book of its own', () => {
  /** A hidden file of a shared book, with notes made only from it that others read */
  const made = async (more: Record<string, unknown> = {}) => {
    await shareBook(owner.ctx, library.book);
    await hideEdition(owner.ctx, library.extra, true);
    const guide = await make(asOwner, 'Only of the extra one', {
      sources: [library.extra],
      ...more,
    });
    const said = toldOf(other.ctx, 'derived_changed');
    await setShared(asOwner, guide);
    await said;
    expect(await sharedWith(asOther)).toEqual(['Only of the extra one']);
    return guide;
  };

  it('has an agent ask when others stop reading notes with it, and names them', async () => {
    await made();
    const move = { edition_id: library.extra };
    const said = await agentSays(owner, 'move_files', move).catch((e: Error) => e.message);
    expect(said).toContain('Nothing was changed');
    expect(said).toContain('your study guide “Only of the extra one”');
    expect(await sharedWith(asOther)).toEqual(['Only of the extra one']);
    await agentAgrees(owner, 'move_files', move);
    expect(await sharedWith(asOther)).toEqual([]);
  });

  /** What the third person hears of the change, once they and the owner have been told of it */
  const hearsThird = async (reason: string, change: () => Promise<unknown>) => {
    const heard = await hearing('owner', async (during) => {
      await during(async () => {
        const said = Promise.all([toldOf(owner.ctx, reason), toldOf(third.ctx, 'derived_changed')]);
        await change();
        await said;
      });
    });
    return heard.third.map((e) => e.data);
  };
  const separateIt = () => asOwner('POST', `/editions/${library.extra}/separate`);
  const removeIt = () => asOwner('DELETE', `/editions/${library.extra}`);

  it.each([
    ['it becomes a book of its own', 'edition_separated', {}, separateIt],
    ['it is removed', 'edition_removed', { scope: true }, removeIt],
  ])('tells those who read its notes when %s', async (_, reason, more, change) => {
    // (Listening takes a world where each has a library.)
    await resetWithThree();
    await made('scope' in more ? { scope: { editionId: library.extra } } : {});
    const heard = await hearsThird(reason, change);
    expect(await sharedWith(asThird)).toEqual([]);
    // Of the notes, in the book they were in. They never saw the file, so they hear nothing of it.
    expect(heard).toEqual([{ reason: 'derived_changed', bookId: library.book }]);
  });

  // 4: someone else's notes stay, without the file's name.
  it.each([
    ['it becomes a book of its own', 'edition_separated', separateIt],
    ['it is removed', 'edition_removed', removeIt],
  ])('tells the maker of notes that lose its name when %s', async (_, reason, change) => {
    await resetWithThree();
    await shareBook(owner.ctx, library.book);
    const made = toldOf(third.ctx, 'derived_changed');
    const guide = await make(asThird, 'Daggoo’s own', { sources: [library.extra] });
    await made;
    const hid = toldOf(owner.ctx, 'edition_changed');
    await hideEdition(owner.ctx, library.extra, true);
    await hid;
    expect(await hearsThird(reason, change)).toEqual([
      { reason: 'derived_changed', bookId: library.book },
    ]);
    expect((await asThird('GET', `/derived/${guide}`)).sources).toEqual([]);
  });

  it('names them in the app’s question too', async () => {
    await made();
    const book = await bookAs(asOwner);
    const file = book.editions.find((e) => e.id === library.extra)!;
    expect(separateWords(book, file).text.join(' ')).toContain(
      'Others lose your study guide “Only of the extra one”',
    );
    // A file that no shared notes were made from alone says nothing of notes.
    const ebook = book.editions.find((e) => e.id === library.ebook)!;
    expect(separateWords(book, ebook).text.join(' ')).not.toContain('study guide');
  });
});

describe('when its maker’s file or account goes', () => {
  it('what others read goes when its maker removes it', async () => {
    await shareBook(owner.ctx, library.book);
    const guide = await make(asOwner, 'The guide');
    await setShared(asOwner, guide);
    await asOwner('DELETE', `/derived/${guide}`);
    expect(await sharedWith(asOther)).toEqual([]);
  });

  it('the list before removing a file says when others read what goes with it', async () => {
    await shareBook(owner.ctx, library.book);
    const guide = await make(asOwner, 'About the extra one', {
      sources: [library.extra],
      scope: { editionId: library.extra },
    });
    await setShared(asOwner, guide);
    const { effects } = await asOwner('POST', '/preview', {
      operation: 'deleteEdition',
      input: { id: library.extra },
    });
    expect(effects.lost.notes).toMatchObject([{ id: guide, shared: true }]);
  });

  it('what they shared on someone else’s book stays with it, as the owner’s', async () => {
    await shareBook(owner.ctx, library.book);
    const guide = await make(asThird, 'Daggoo’s guide');
    const kept = await make(asThird, 'Daggoo’s own');
    await setShared(asThird, guide);
    await removePerson(owner.ctx, ids.third);
    await ctx.sql`update users set removed_at = now() - make_interval(days => 40) where id = ${ids.third}`;
    await deleteLeftPeople(system(ctx));
    expect((await bookAs(asOwner)).derived!.map((d) => d.id)).toContain(guide);
    expect((await bookAs(asOwner)).derived!.map((d) => d.id)).not.toContain(kept);
    expect(await sharedWith(asOther)).toEqual(['Daggoo’s guide']);
    expect((await bookAs(asOther)).sharedDerived![0]!.by.name).toBe('Ishmael');
  });
});

describe('a book that becomes part of another', () => {
  it.each([
    ['both are shared', true],
    ['it was not shared itself', false],
  ])('keeps what was shared only when %s', async (_, both) => {
    await shareBook(owner.ctx, library.other);
    const guide = (
      await asOwner('POST', `/books/${library.other}/derived`, {
        kind: 'study_guide',
        title: 'Comes along',
        format: 'markdown',
        body: 'x',
        provenance: { madeBy: 'owner' },
      })
    ).id as string;
    await setShared(asOwner, guide);
    if (!both) await stopSharingBook(owner.ctx, library.other);
    await shareBook(owner.ctx, library.book);
    await asOwner('POST', `/books/${library.book}/merge`, { bookIds: [library.other] });
    expect(await sharedWith(asOther)).toEqual(both ? ['Comes along'] : []);
  });
});

describe('what someone who is removed had shared', () => {
  beforeEach(resetWithThree);

  it.each([
    [
      'on someone else’s book',
      () => ({ by: asThird, who: third, book: library.book, host: owner }),
    ],
    [
      'on their own book, which goes to whoever runs the server',
      () => ({ by: asOther, who: other, book: otherLibrary.book, host: other }),
    ],
  ])('goes on only as others read it: %s', async (_, where) => {
    const { by, who, book, host } = where();
    await shareBook(host.ctx, book);
    // A first try, kept in a file, from before it was shared.
    const upload = (await by('POST', '/uploads?name=draft.md', Buffer.from('A first try.'))).id;
    const guide = (
      await by('POST', `/books/${book}/derived`, {
        kind: 'study_guide',
        title: 'Goes on',
        format: 'markdown',
        upload,
        provenance: { madeBy: 'owner', note: 'For myself' },
      })
    ).id as string;
    const [first] = await ctx.sql<{ folder: string; rel: string }[]>`
      select b.folder, v.rel_path as rel from derived_versions v
      join derived_items i on i.id = v.item_id join books b on b.id = i.book_id where i.id = ${guide}`;
    const file = path.join(ctx.config.libraryDir, first!.folder, first!.rel);
    await by('POST', `/derived/${guide}/versions`, {
      format: 'markdown',
      body: 'As shared.',
      provenance: { madeBy: 'librarian', agent: 'Secret agent', model: 'a-model', costUsd: 2 },
    });
    await setShared(by, guide);

    // The old file can't be deleted just now.
    chmodSync(path.dirname(file), 0o500);
    try {
      await removePerson(owner.ctx, who.id);
      await ctx.sql`update users set removed_at = now() - make_interval(days => 40) where id = ${who.id}`;
      expect(await deleteLeftPeople(system(ctx))).toBe(1);
      await settle();
      expect(existsSync(file)).toBe(true);
    } finally {
      chmodSync(path.dirname(file), 0o700);
    }
    await sweepFolders(system(ctx));
    expect(existsSync(file)).toBe(false);
    expect(await ctx.sql`select 1 from removed_files`).toHaveLength(0);

    const kept = (await asOwner('GET', `/derived/${guide}`)) as DerivedItemDetail;
    expect(kept.by).toBeUndefined();
    expect(kept.body).toBe('As shared.');
    expect(kept.versions).toBe(1);
    expect(kept.history.map((h) => [h.version, h.provenance])).toEqual([
      [2, { madeBy: 'librarian', model: 'a-model' }],
    ]);
    await expect(asOwner('GET', `/derived/${guide}?version=1`)).rejects.toThrow('404');
    const all = JSON.stringify([kept, await asOwner('GET', `/books/${book}`)]);
    expect(all).not.toMatch(/Secret agent|costUsd|For myself/);
    // Made again, it counts on from there.
    expect(((await newVersion(asOwner, guide, 'Again')) as DerivedItemDetail).shown).toBe(3);
    expect(await agentSays(owner, 'get_study_material', { item_id: guide })).toContain(
      'version 3 of 3',
    );
  });
});
