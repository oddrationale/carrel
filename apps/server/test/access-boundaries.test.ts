/** When two checks apply to one result, exercise each with a row the other would allow. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vite-plus/test';
import { audiobookChapters, libraryHome, listBooks } from '../src/services/books.js';
import { addToShelf } from '../src/services/catalog.js';
import { getTranscript } from '../src/services/derived.js';
import { search } from '../src/services/search.js';
import { studySummary } from '../src/services/study.js';
import {
  asOther,
  asOwner,
  ctx,
  library,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
} from './access-world.js';

beforeAll(() => startWorld('boundaries'));
afterAll(stopWorld);
beforeEach(reset);

it('requires both a shelf of mine and a book I can see', async () => {
  const shelf = await asOther('POST', '/shelves', { name: 'Sea' });
  await expect(addToShelf(other.ctx, shelf.id, library.book)).rejects.toThrow('not found');
  await ctx.sql`update books set shared_at=now() where id in (${library.book},${library.other})`;
  await expect(addToShelf(other.ctx, library.shelf, library.other)).rejects.toThrow('not found');
  expect(await listBooks(other.ctx, { shelf: library.shelf })).toEqual({ items: [], total: 0 });
  expect((await listBooks(other.ctx, {})).items.map((b) => b.needsLook)).toEqual([false, false]);
});

it('lets a second reader save an earlier place independently', async () => {
  await ctx.sql`update books set shared_at=now() where id=${library.book}`;
  const id = library.ebook;
  const p = await asOther('PUT', `/progress/${id}`, {
    locator: { editionId: id, fraction: 0.1 },
    fraction: 0.1,
    label: 'Earlier',
    clientUpdatedAt: '2020-01-01T00:00:00Z',
  });
  expect(p.fraction).toBe(0.1);
  expect((await asOwner('GET', `/progress/${id}`)).fraction).toBe(0.4);
});

it('keeps private sources out of chapters, notes and transcripts even when their book is visible', async () => {
  const { audiobook, book, extra } = library;
  expect(await audiobookChapters(other.ctx, book, audiobook)).toBeNull();
  await ctx.sql`update books set shared_at=now() where id=${book}`;
  await ctx.sql`update editions set added_by=${other.id} where id=${extra}`;
  await expect(
    asOwner('POST', `/books/${book}/derived`, {
      kind: 'summary',
      title: 'One',
      format: 'markdown',
      body: 'One',
      sources: [extra],
      provenance: { madeBy: 'owner' },
    }),
  ).rejects.toThrow('bad_source');
  // Also an old transcript with a missing or now private source.
  await ctx.sql`update derived_items set sources=array_append(sources,${extra}::uuid) where book_id=${book} and kind='transcript'`;
  await expect(getTranscript(owner.ctx, audiobook)).rejects.toThrow('no transcript');
});

it('leaves no hint of an upcoming review on a book now in the trash', async () => {
  await ctx.sql`update books set deleted_at=now() where id=${library.book}`;
  await ctx.sql`update card_states set due=now()+interval '10 minutes', state=2`;
  expect((await studySummary(owner.ctx)).soon).toBeUndefined();
});

it('applies visibility before the limits on search results and Continue', async () => {
  // Twenty better matches and ten more recent places, all on books one cannot open.
  await ctx.sql`with missing as (
    insert into books(owner_id,title,sort_title,norm_title,folder,cover_color,deleted_at)
    select ${owner.id},'Nights','A','nights','Elsewhere/'||n,'#333',now() from generate_series(1,20) n returning id
  ), files as (
    insert into editions(book_id,kind,format,title,content_hash)
    select id,'ebook','epub','Nights',id::text from missing returning id
  )
  insert into progress(user_id,edition_id,locator,fraction,label,updated_at)
  select ${owner.id},id,'{}',0.3,'Here',now()+interval '1 minute' from files`;
  expect((await libraryHome(owner.ctx)).continue.map((b) => b.id)).toEqual([library.book]);
  expect((await search(owner.ctx, 'Nights')).books.map((b) => b.id)).toContain(library.book);
});
