/**
 * What the book page says about who sees a file (`editionSeenBy` in packages/shared), held against what each
 * person on the server really finds. Three people: the book's owner, someone who added files, and a reader.
 */
import {
  AGREED_HEADER,
  API_LEVEL,
  API_LEVEL_HEADER,
  editionSeenBy,
  type BookDetail,
  type NeedsLook,
} from '@carrel/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { hideEdition, shareEdition, stopSharingBook } from '../src/services/sharing.js';
import { addTo, gather, PEOPLE, type Added } from './added-world.js';
import {
  app,
  asOwner,
  ctx,
  library,
  other,
  owner,
  startWorld,
  stopWorld,
  third,
} from './access-world.js';

let added: Added;
beforeAll(() => startWorld('seen'));
afterAll(stopWorld);
beforeEach(async () => {
  added = await gather();
});

const names = () => ({ owner: owner.name, adder: other.name, reader: third.name });

/** Each person's page of a book; nothing for someone who can't open it. */
async function pages(bookId: string): Promise<Map<string, BookDetail>> {
  const out = new Map<string, BookDetail>();
  for (const [person, as] of PEOPLE) {
    const page = await as()('GET', `/books/${bookId}`).catch((e: Error) => {
      if (!e.message.startsWith('404 ')) throw e;
    });
    if (page) out.set(person, page as BookDetail);
  }
  return out;
}

/** For every file on everyone's page: the label names exactly the people who have it on theirs. */
async function labelsAreTrue(bookId = library.book): Promise<Record<string, string>> {
  const all = await pages(bookId);
  const said: Record<string, string> = {};
  for (const [viewer, page] of all)
    for (const e of page.editions) {
      const has = [...all]
        .filter(([, p]) => p.editions.some((x) => x.id === e.id))
        .map(([person]) => person)
        .sort();
      const seen = editionSeenBy(page, e);
      said[`${viewer} ${e.id}`] = seen.label;
      const meant =
        seen.who === 'everyone'
          ? PEOPLE.map(([person]) => person)
          : seen.who === 'you'
            ? [viewer]
            : [
                viewer,
                ...Object.entries(names())
                  .filter(([, name]) => seen.label === `You and ${name}`)
                  .map(([person]) => person),
              ];
      expect(has, `${viewer} is told "${seen.label}" of ${e.title}`).toEqual([...meant].sort());
    }
  return said;
}

describe('who a file is said to be seen by', () => {
  it('is true of what came with a shared book, and of what was added to it', async () => {
    const said = await labelsAreTrue();
    expect(said[`owner ${library.ebook}`]).toBe('Everyone');
    expect(said[`reader ${added.audio}`]).toBe('Everyone');
    expect(said[`adder ${added.draft}`]).toBe('Only you');
  });

  it('is true of a file the owner of the book hid', async () => {
    await hideEdition(owner.ctx, added.audio, true);
    const said = await labelsAreTrue();
    expect(said[`owner ${added.audio}`]).toBe(`You and ${other.name}`);
    expect(said[`adder ${added.audio}`]).toBe(`You and ${owner.name}`);
    expect(said[`reader ${added.audio}`]).toBeUndefined();
  });

  it('is true once whoever added a hidden file stops sharing it', async () => {
    await hideEdition(owner.ctx, added.audio, true);
    await shareEdition(other.ctx, added.audio, false);
    const said = await labelsAreTrue();
    expect(said[`adder ${added.audio}`]).toBe('Only you');
    expect(said[`owner ${added.audio}`]).toBeUndefined();
  });

  it('is true of a file its adder keeps to themselves again', async () => {
    await shareEdition(other.ctx, added.copy, false);
    const said = await labelsAreTrue();
    expect(said[`adder ${added.copy}`]).toBe('Only you');
  });

  it('is true of a file the owner adds to their shared book', async () => {
    const kept = await addTo(asOwner, library.book, 'e.epub', 'Owner’s second copy');
    const shown = await addTo(asOwner, library.book, 'f.epub', 'Owner’s third', { share: true });
    const said = await labelsAreTrue();
    expect(said[`owner ${kept}`]).toBe('Only you');
    expect(said[`reader ${kept}`]).toBeUndefined();
    expect(said[`reader ${shown}`]).toBe('Everyone');
  });

  it('is true of a book that isn’t shared any more, and of what moved out of it', async () => {
    await stopSharingBook(owner.ctx, library.book);
    const said = await labelsAreTrue();
    expect(said[`owner ${library.ebook}`]).toBe('Only you');
    const theirs = (await asOtherBooks()).filter((id) => id !== library.book);
    for (const id of theirs) await labelsAreTrue(id);
  });

  it('lists summaries and notes on nobody’s page but their maker’s', async () => {
    const all = await pages(library.book);
    for (const [viewer, page] of all)
      for (const item of (page.derived ?? []).filter((d) => d.kind === 'summary')) {
        const has = [...all].filter(([, p]) => p.derived?.some((d) => d.id === item.id));
        expect(has.map(([person]) => person)).toEqual([viewer]);
      }
  });
});

describe('which copy a “second copy” item is about', () => {
  const item = async (userId: string, editionId: string) =>
    (
      await ctx.sql<{ id: string }[]>`
        insert into needs_look (user_id, book_id, edition_id, kind, title, reason, source_label, action)
        values (${userId}::uuid, ${library.book}::uuid, ${editionId}::uuid, 'duplicate', 'Nights',
          'Looks like a second copy', 'Books', 'merge')
        returning id`
    )[0]!.id;
  const listed = async (as: typeof asOwner) =>
    new Map<string, string | undefined>(
      (await as('GET', '/needs-a-look')).items.map((n: NeedsLook) => [n.id, n.editionId]),
    );

  it('names the copy only to someone who can see it', async () => {
    const mine = await item(owner.id, library.ebook);
    // (About a file that someone else added and keeps to themselves.)
    const unseen = await item(owner.id, added.draft);
    const theirs = await item(other.id, added.draft);

    const owners = await listed(asOwner);
    expect(owners.get(mine)).toBe(library.ebook);
    expect(owners.has(unseen)).toBe(true);
    expect(owners.get(unseen)).toBeUndefined();
    expect(owners.has(theirs)).toBe(false);
    const adders = await listed(PEOPLE[1][1]());
    expect(adders.get(theirs)).toBe(added.draft);
    expect(adders.has(mine)).toBe(false);
  });

  /** What the web does for “Remove this copy”: with the mark of the question it showed. */
  const remove = async (editionId: string, mark: string) => {
    const res = await app.request(`/api/v1/editions/${editionId}`, {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${owner.session}`,
        [API_LEVEL_HEADER]: String(API_LEVEL),
        [AGREED_HEADER]: mark,
      },
    });
    return { status: res.status, body: (await res.json()) as { error?: { code: string } } };
  };
  const question = (id: string) =>
    asOwner('POST', '/preview', { operation: 'deleteEdition', input: { id } });
  const editions = async (): Promise<string[]> =>
    (await asOwner('GET', `/books/${library.book}`)).editions.map((e: { id: string }) => e.id);

  it('takes the item with the copy when it is removed, and says when each was added', async () => {
    const twin = await addTo(asOwner, library.book, 'e.epub', 'Owner’s second copy');
    const id = await item(owner.id, twin);
    const page: BookDetail = await asOwner('GET', `/books/${library.book}`);
    for (const e of page.editions) expect(Date.parse(e.addedAt!)).toBeGreaterThan(0);
    const { mark } = await question(twin);
    expect((await remove(twin, mark)).status).toBe(200);
    expect(await editions()).not.toContain(twin);
    expect((await listed(asOwner)).has(id)).toBe(false);
  });

  it('doesn’t remove a copy once the other one has gone since the question', async () => {
    const twin = await addTo(asOwner, library.book, 'e.epub', 'Owner’s second copy');
    await item(owner.id, twin);
    const { mark } = await question(twin);
    await asOwner('DELETE', `/editions/${library.ebook}`);
    const answer = await remove(twin, mark);
    expect([answer.status, answer.body.error?.code]).toEqual([409, 'changed']);
    expect(await editions()).toContain(twin);
  });
});

const asOtherBooks = async (): Promise<string[]> =>
  (await PEOPLE[1][1]()('GET', '/books?limit=100')).items.map((b: { id: string }) => b.id);
