import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  type BookDetail,
  CreateDerivedRequest,
  PatchBookRequest,
  PutAlignmentRequest,
  PutTranscriptRequest,
  deleteShelfText,
  type CreateCardRequest,
  type DerivedScope,
  SHELF_ADD_MAX,
} from '@carrel/shared';
import { seeBook, seeEdition } from '../services/access.js';
import { bookDetail, getEdition, inViewersBook, summariesByIds } from '../services/books.js';
import {
  addToShelf,
  createShelf,
  deleteShelf,
  listShelves,
  patchBook,
  removeFromShelf,
  renameShelf,
} from '../services/catalog.js';
import {
  addDerivedVersion,
  createDerived,
  getDerived,
  putAlignment,
  putTranscript,
} from '../services/derived.js';
import { patchEdition } from '../services/editions.js';
import { moveIntoBook, separateEdition } from '../services/move-editions.js';
import {
  doLibraryWork,
  isBigWork,
  startLibraryJob,
  type LibraryWork,
} from '../services/library-jobs.js';
import { KEEP_MANUAL, requestBackup } from '../services/backups.js';
import { requestScan } from '../services/sources.js';
import { addCard, cardsChanged, deckOfBook, patchCard } from '../services/study.js';
import { recordActivity, signLink } from '../services/tokens.js';
import { discardUpload, getUpload } from '../services/uploads.js';
import {
  appLink,
  cardSource,
  findChapter,
  readableEdition,
  textChapters,
  type TextChapter,
} from '../services/text.js';
import { parseCaptions } from '../lib/captions.js';
import { badRequest, notFound } from '../lib/http.js';
import { addedText, laterChapters, whoSees } from './added.js';
import {
  agreedCode,
  asQuestion,
  callFirst,
  askAboutChapters,
  askAboutJoining,
  askAboutSeparating,
  byline,
  mustAgree,
  named,
  STAYS_WITH_THEM,
  takenOutAgain,
  which,
} from './agree.js';
import { bookLine, count, editionLine, kindLabel, plain, quoted } from './format.js';
import { idOf } from './ids.js';
import {
  ADDS,
  noteChange,
  ownerTool,
  provenanceFrom,
  REPLACES,
  startedWork,
  writeTool,
  type ToolEnv,
} from './env.js';
import { base, bookId, anId } from './read-tools.js';
import type { ServerContext } from '@modelcontextprotocol/server';

const model = z
  .string()
  .max(200)
  .optional()
  .describe('The model that wrote it: your own model id, such as claude-sonnet-5-5');
const cost = z
  .number()
  .min(0)
  .optional()
  .describe(
    'What paid services charged for making it, in US dollars. Leave out when nothing was paid',
  );
const audioProvenance = {
  model: z
    .string()
    .max(200)
    .optional()
    .describe('The model that made it, for example the text-to-speech model'),
  service: z
    .string()
    .max(100)
    .optional()
    .describe('Where the model ran, e.g. "openrouter" or "elevenlabs"'),
  provider: z.string().max(100).optional().describe('Who made the model, e.g. "elevenlabs"'),
  voice: z.string().max(200).optional().describe('Voice id'),
  voice_name: z.string().max(200).optional().describe('Voice name to show, e.g. "Sarah"'),
  cost_usd: cost,
  note: z.string().max(2000).optional(),
};
const extent = z
  .enum(['full', 'excerpt', 'adaptation', 'companion'])
  .optional()
  .describe(
    'How much of the book it is. excerpt: only part of it, such as one chapter read aloud (set it to full once the rest is added); ' +
      'adaptation: rewritten or condensed, such as a plain-English or Cliff Notes version; ' +
      'companion: something that goes with the book, such as a workbook. ' +
      'Only places in the full book count as the reader’s place, and the others don’t open by default',
  );
const uploadId = anId.describe('The id an upload answered with (see create_upload_link)');

export function registerWriteTools(env: ToolEnv) {
  const { ctx, who } = env;

  // ---------------------------------------------------------------- flashcards
  writeTool(
    env,
    'add_cards',
    {
      title: 'Add flashcards',
      description:
        'Add flashcards to a book’s deck. Give each card the chapter and paragraph it comes from, so the user can go back to the passage. ' +
        'Cards are plain text, without Markdown. Cards whose question is already in the deck are skipped.',
      input: z.object({
        book_id: bookId,
        edition_id: anId
          .optional()
          .describe('The edition the chapter numbers refer to; defaults to the one read_text uses'),
        cards: z
          .array(
            z.object({
              question: z.string().trim().min(1).max(10_000),
              answer: z.string().trim().min(1).max(10_000),
              chapter: z.number().int().min(1).optional().describe('Chapter number'),
              paragraph: z.number().int().min(1).optional().describe('Paragraph number in it'),
            }),
          )
          .min(1)
          .max(100),
      }),
      // (A question that is in the deck already is skipped.)
      annotations: { ...ADDS, idempotentHint: true },
    },
    async (a) => {
      const book = await liveTitle(env, a.book_id);
      const sources: CreateCardRequest['source'][] = [];
      if (a.cards.some((c) => c.chapter)) {
        const e = await readableEdition(ctx, a.book_id, a.edition_id);
        const chapters = await textChapters(ctx, e.id);
        for (const c of a.cards)
          sources.push(
            c.chapter ? await cardSource(ctx, e.id, chapters, c.chapter, c.paragraph) : undefined,
          );
      }
      const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
      const have = new Set((await deckOfBook(ctx, a.book_id)).cards.map((c) => norm(c.question)));
      const ids: string[] = [];
      let skipped = 0;
      await ctx.sql.begin(async (tx) => {
        const q = { ...ctx, sql: tx as unknown as typeof ctx.sql };
        for (const [i, c] of a.cards.entries()) {
          if (have.has(norm(c.question))) {
            skipped++;
            continue;
          }
          have.add(norm(c.question));
          const source = sources[i];
          const card = await addCard(q, {
            bookId: a.book_id,
            question: c.question,
            answer: c.answer,
            ...(source ? { source } : {}),
          });
          ids.push(card.id);
        }
      });
      const { deck } = await deckOfBook(ctx, a.book_id);
      if (ids.length) {
        cardsChanged(ctx, { bookId: a.book_id });
        await noteChange(env, 'add_cards', `Added ${count(ids.length, 'card')}`, a.book_id);
      }
      return [
        `Added ${count(ids.length, 'card')} to ${book}.${skipped ? ` Skipped ${skipped} already in the deck.` : ''}`,
        `${count(deck.total, 'card')} in the deck, ${deck.due} due today.`,
        `View the deck: ${appLink.deck(ctx, deck.id)}`,
        ids.length ? `card_ids: ${ids.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    },
  );

  writeTool(
    env,
    'update_card',
    {
      title: 'Change a flashcard',
      description:
        'Reword a flashcard, or suspend it so it stops coming up. The review schedule is kept.',
      input: z.object({
        card_id: anId.describe('A card_id from get_deck'),
        question: z.string().trim().min(1).max(10_000).optional(),
        answer: z.string().trim().min(1).max(10_000).optional(),
        suspended: z.boolean().optional(),
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const c = await patchCard(ctx, a.card_id, {
        ...(a.question !== undefined ? { question: a.question } : {}),
        ...(a.answer !== undefined ? { answer: a.answer } : {}),
        ...(a.suspended !== undefined ? { suspended: a.suspended } : {}),
      });
      cardsChanged(ctx, c);
      await noteChange(env, 'update_card', 'Changed a card', c.bookId);
      return `Saved.\nQ: ${c.question}\nA: ${c.answer}${c.suspended ? '\nSuspended.' : ''}`;
    },
  );

  // ---------------------------------------------------------------- shelves
  writeTool(
    env,
    'create_shelf',
    {
      title: 'Make a shelf',
      description:
        'Make a new, empty shelf: the user’s own, which only they see, or with shared one of the shared library, ' +
        'which everyone on the server sees. Make a shared one only when the user asked for that.',
      input: z.object({
        name: z.string().trim().min(1).max(200),
        shared: z
          .boolean()
          .default(false)
          .describe('true: a shelf of the shared library. It takes only books that are shared'),
      }),
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a) => {
      const s = await createShelf(ctx, a.name, a.shared);
      await noteChange(env, 'create_shelf', `Made ${theShelf(s)}`);
      return [
        `Made ${theShelf(s)}. shelf_id: ${idOf('shelf', s.id)}`,
        s.shared
          ? 'Everyone on this server sees it, and can put shared books on it and take them off. Only the user and whoever runs the server can rename or delete it.'
          : 'Only the user sees it.',
      ].join('\n');
    },
  );

  const theShelf = (s: { name: string; shared?: boolean | undefined }) =>
    `the ${s.shared ? 'shared ' : ''}shelf ${quoted(s.name)}`;
  const findShelf = async (id: string) => {
    const s = (await listShelves(ctx)).find((x) => x.id === id);
    if (!s) throw notFound('Shelf not found.');
    return s;
  };
  const shelfId = anId.describe('A shelf_id from list_shelves');
  const shelfBooks = z.object({
    shelf_id: shelfId,
    book_ids: z.array(anId).min(1).max(SHELF_ADD_MAX),
  });

  writeTool(
    env,
    'add_to_shelf',
    {
      title: 'Put books on a shelf',
      description:
        'Put one or more books on a shelf. A shelf of the shared library takes only books that are shared, ' +
        'and set_book_sharing shares one, which asks the user first.',
      input: shelfBooks,
      annotations: { ...ADDS, idempotentHint: true },
    },
    async (a) => {
      const { shelf, added } = await addToShelf(ctx, a.shelf_id, ...a.book_ids);
      const others = new Set(a.book_ids).size - added.length;
      const already = `${count(others, 'book')} ${others === 1 ? 'was' : 'were'} on it already.`;
      if (!added.length) return `Nothing changed on ${theShelf(shelf)}: ${already}`;
      const put = `Put ${count(added.length, 'book')} on ${theShelf(shelf)}`;
      await noteChange(env, 'add_to_shelf', put, added.length === 1 ? added[0] : undefined);
      return [
        `${put}.`,
        ...(shelf.shared ? ['Everyone on this server sees that.'] : []),
        ...(others ? [already] : []),
      ].join(' ');
    },
  );

  writeTool(
    env,
    'remove_from_shelf',
    {
      title: 'Take books off a shelf',
      description:
        'Take books off a shelf. The books stay in the library. From a shelf of the shared library they are gone for everyone.',
      input: shelfBooks,
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const shelf = await findShelf(a.shelf_id);
      const removed = await removeFromShelf(ctx, a.shelf_id, ...a.book_ids);
      // (The same for a book that the user can't see: this doesn't say that it exists.)
      const others = new Set(a.book_ids).size - removed.length;
      const notOnIt = `${count(others, 'book')} ${others === 1 ? 'wasn’t' : 'weren’t'} on it.`;
      if (!removed.length) return `Nothing changed on ${theShelf(shelf)}: ${notOnIt}`;
      const took = `Took ${count(removed.length, 'book')} off ${theShelf(shelf)}`;
      await noteChange(
        env,
        'remove_from_shelf',
        took,
        removed.length === 1 ? removed[0] : undefined,
      );
      return `${took}.${others ? ` ${notOnIt}` : ''}`;
    },
  );

  writeTool(
    env,
    'rename_shelf',
    {
      title: 'Rename a shelf',
      description:
        'Give a shelf another name. Its books stay on it. ' +
        'One of the shared library only when the user made it or runs the server; everyone sees the new name.',
      input: z.object({ shelf_id: shelfId, name: z.string().trim().min(1).max(200) }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const was = await findShelf(a.shelf_id);
      const s = await renameShelf(ctx, a.shelf_id, a.name);
      if (s.name === was.name) return `The shelf is already called ${quoted(s.name)}.`;
      const renamed = `Renamed ${theShelf(was)} to ${quoted(s.name)}`;
      await noteChange(env, 'rename_shelf', renamed);
      return `${renamed}.`;
    },
  );

  writeTool(
    env,
    'delete_shelf',
    {
      title: 'Delete a shelf',
      description:
        'Delete a shelf. The books on it stay in the library. ' +
        'One of the user’s own goes at once: first tell them its name and how many books are on it (list_shelves has both), and wait for their yes. ' +
        `One of the shared library is gone for everyone on the server, and only the user who made it or runs the server can delete it. ${callFirst} ` +
        'To take some books off and keep the shelf, use remove_from_shelf.',
      input: z.object({ shelf_id: shelfId, code: agreedCode }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const { books, ...shelf } = await deleteShelf(ctx, a.shelf_id, async (now, was) => {
        const what = `${theShelf(was)} with ${count(was.books.filter((b) => !b.trashed).length, 'book')}`;
        if (was.shared)
          mustAgree(env, 'delete_shelf', a.code, {
            about: [a.shelf_id, was.books.map((b) => b.id)],
            words: [
              `${what.replace(/^t/, 'T')} is deleted. ${deleteShelfText(was)}`,
              'You can make it again, with the same books, as long as they are shared.',
            ],
          });
        await recordActivity(now, who, {
          tool: 'delete_shelf',
          client: env.agent,
          summary: `Deleted ${what}`,
          details: was.books
            .map(
              (b) =>
                `${quoted(b.title)}${b.authors ? ` by ${plain(b.authors)}` : ''}${b.trashed ? ' (in the trash)' : ''}`,
            )
            .join('\n'),
        });
      });
      // A book in the trash can't be put on a shelf, and one that can't be put there stops the others.
      const [here, trashed] = [books.filter((b) => !b.trashed), books.filter((b) => b.trashed)];
      const calls = Array.from({ length: Math.ceil(here.length / SHELF_ADD_MAX) }, (_, i) =>
        here.slice(i * SHELF_ADD_MAX, (i + 1) * SHELF_ADD_MAX).map((b) => b.id),
      );
      return [
        `Deleted ${theShelf(shelf)}.${books.length ? ' The books that were on it are as they were.' : ''}`,
        'Recent changes in the app (Settings, Connections) says what was on it.',
        calls.length
          ? `To make it again: create_shelf${shelf.shared ? ' with shared: true' : ''}, then add_to_shelf with book_ids: ${calls.map((ids) => ids.map((id) => idOf('book', id)).join(', ')).join('\nand once more with book_ids: ')}`
          : '',
        trashed.length
          ? `${trashed.length === 1 ? 'One book on it is' : `${trashed.length} books on it are`} in the trash. restore_from_trash has to put ${trashed.length === 1 ? 'it' : 'them'} back before add_to_shelf takes ${trashed.length === 1 ? 'it' : 'them'}:\n${trashed.map((b) => `${quoted(b.title)} (book_id: ${idOf('book', b.id)})`).join('\n')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');
    },
  );

  // ---------------------------------------------------------------- summaries and notes
  const chaptersOf = {
    from_chapter: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('First chapter it covers (number from get_contents). Leave out for the whole book'),
    to_chapter: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Last chapter it covers; defaults to from_chapter'),
    spoiler_free: z
      .boolean()
      .default(false)
      .describe('True when it gives nothing away, so it’s shown however far the reader is'),
  };

  const coverage = async (
    id: string,
    a: {
      edition_id?: string | undefined;
      from_chapter?: number | undefined;
      to_chapter?: number | undefined;
      spoiler_free: boolean;
    },
  ): Promise<{ scope: DerivedScope; reaches: number | null; editionId: string }> => {
    const e = await readableEdition(ctx, id, a.edition_id);
    const chapters = await textChapters(ctx, e.id);
    if (a.from_chapter === undefined && a.to_chapter === undefined)
      return { scope: {}, reaches: a.spoiler_free ? null : 1, editionId: e.id };
    // A chapter of an excerpt or adaptation says nothing about where it is in the book.
    const apart =
      !!e.extent && (await bookDetail(ctx, id)).editions.some((x) => !x.extent && inViewersBook(x));
    const from = findChapter(chapters, a.from_chapter ?? 1);
    const to = findChapter(chapters, a.to_chapter ?? from.index);
    if (to.index < from.index) throw badRequest('to_chapter comes before from_chapter.');
    const label = (c: TextChapter) => c.label || `Section ${c.index}`;
    const start = (c: TextChapter) =>
      c.startMs !== undefined
        ? { editionId: e.id, audioMs: c.startMs }
        : { editionId: e.id, href: c.href, fraction: c.start };
    return {
      scope: {
        editionId: e.id,
        chapter: (from === to ? label(from) : `${label(from)} – ${label(to)}`).slice(0, 500),
        start: start(from),
        end: start(to),
      },
      reaches: a.spoiler_free ? null : apart ? 1 : Math.min(1, to.end),
      editionId: e.id,
    };
  };

  writeTool(
    env,
    'save_notes',
    {
      title: 'Save a summary or notes',
      description:
        'Save something you wrote about a book (a summary, chapter notes, a study guide) as Markdown, so the user can read it in the app. ' +
        'Say which chapters it covers: the app hides notes about chapters the reader hasn’t reached. To redo existing notes, use update_notes.',
      input: z.object({
        book_id: bookId,
        kind: CreateDerivedRequest.shape.kind.describe(
          'summary, chapter_notes or study_guide; or another short name in lower_case',
        ),
        title: z.string().trim().min(1).max(500).describe('e.g. "Chapter 3: notes"'),
        markdown: z.string().min(1).max(500_000),
        edition_id: anId.optional().describe('The edition you read; defaults to the ebook'),
        ...chaptersOf,
        model,
        cost_usd: cost,
      }),
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a) => {
      const c = await coverage(a.book_id, a);
      const d = await createDerived(ctx, a.book_id, {
        kind: a.kind,
        title: a.title,
        format: 'markdown',
        body: a.markdown,
        scope: c.scope,
        reaches: c.reaches,
        sources: [c.editionId],
        provenance: provenanceFrom(env, a),
      });
      await noteChange(
        env,
        'save_notes',
        `Saved ${kindLabel(d.kind)}: ${quoted(d.title)}`,
        a.book_id,
      );
      return `Saved ${quoted(d.title)}.\nRead it: ${appLink.item(ctx, a.book_id, d.id)}\nitem_id: ${idOf('note', d.id)}`;
    },
  );

  writeTool(
    env,
    'update_notes',
    {
      title: 'Update a summary or notes',
      description:
        'Save a new version of a summary or notes. The old version is kept, and the user can go back to it. ' +
        'When the user shares it with others, they get the new version, so then nothing is saved at first: call it without a code before you ask the user, and the answer is what to show them.',
      input: z.object({
        item_id: anId.describe('An item_id from get_book'),
        markdown: z.string().min(1).max(500_000),
        title: z.string().trim().min(1).max(500).optional(),
        model,
        cost_usd: cost,
        code: agreedCode,
      }),
      // Adds: the version before stays, and the app opens it. A title it had is in Recent changes.
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a) => {
      const before = await getDerived(ctx, a.item_id);
      if (!/^(markdown|md|text)$/.test(before.format))
        throw badRequest('That item isn’t text that can be rewritten.');
      // When others read it, the service asks first and writes the line for Recent changes itself.
      const readByOthers =
        !!before.shared && !!(await summariesByIds(ctx, [before.bookId]))[0]?.shared;
      const d = await addDerivedVersion(
        ctx,
        a.item_id,
        {
          format: 'markdown',
          body: a.markdown,
          provenance: provenanceFrom(env, a),
          ...(a.title ? { title: a.title } : {}),
        },
        { mark: a.code },
      ).catch((e: unknown) => {
        throw asQuestion(e, 'update_notes', a.code);
      });
      if (!readByOthers)
        await noteChange(
          env,
          'update_notes',
          `Saved a new version of ${quoted(d.title)}${d.title === before.title ? '' : `, which was called ${quoted(before.title)}`}`,
          d.bookId,
        );
      return `Saved version ${d.version} of ${quoted(d.title)}.\nRead it: ${appLink.item(ctx, d.bookId, d.id)}`;
    },
  );

  // ---------------------------------------------------------------- editions and files
  writeTool(
    env,
    'update_edition',
    {
      title: 'Change an edition',
      description:
        'Rename an edition, set its narrators, say that it’s only an excerpt, an adaptation or a companion of the book, or choose it as the one that opens when the user reads or listens.',
      input: z.object({
        edition_id: anId,
        title: z.string().trim().min(1).max(500).optional(),
        narrators: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
        preferred: z
          .boolean()
          .optional()
          .describe('true: open this one; false: let Carrel choose again'),
        extent,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const e = await patchEdition(ctx, a.edition_id, {
        ...(a.title !== undefined ? { title: a.title } : {}),
        ...(a.narrators !== undefined ? { narrators: a.narrators } : {}),
        ...(a.preferred !== undefined ? { preferred: a.preferred } : {}),
        ...(a.extent ? { extent: a.extent } : {}),
      });
      await noteChange(env, 'update_edition', `Changed the edition ${quoted(e.title)}`, e.bookId);
      return `Saved. ${editionLine(e)}`;
    },
  );

  writeTool(
    env,
    'move_into_book',
    {
      title: 'Move books into another book',
      description:
        'Move books that are in the library on their own into the book they belong to: a workbook or course handout that goes with a book (companion, shown under Study), or the same book in another format (same_book). ' +
        'Their files, places, flashcards and notes move along, and they stop being books of their own. With same_book the book also takes their places on shelves; otherwise those are lost, and the answer says which they were. separate_edition takes a file out again with the notes made only from it, but the flashcards and other notes stay, and it’s on no shelf then. ' +
        'Into a shared book, what only the user could see stays hidden from others, unless share_with_everyone. ' +
        'When joining would change who sees a book, nothing is done until the user agreed to that.',
      input: z.object({
        book_id: bookId.describe('The book to move them into'),
        from_book_ids: z.array(anId).min(1).max(100).describe('The books to move'),
        as: z
          .enum(['companion', 'excerpt', 'adaptation', 'same_book'])
          .default('companion')
          .describe('What they are to the book'),
        share_with_everyone: shareWithEveryone,
        code: agreedCode,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const ids = [...new Set(a.from_book_ids)];
      for (const id of [a.book_id, ...ids]) await seeBook(ctx, id);
      const from = await summariesByIds(ctx, ids);
      let shelves: string[] = [];
      const b = await moveIntoBook(ctx, a.book_id, ids, {
        as: a.as === 'same_book' ? 'full' : a.as,
        share: a.share_with_everyone,
        check: async (now) => {
          const j = await askAboutJoining(now, ids, a.book_id, a.as, a.share_with_everyone);
          shelves = j.shelves;
          if (j.question) mustAgree(env, 'move_into_book', a.code, j.question);
        },
      });
      await noteChange(env, 'move_into_book', `Moved ${named(from)} into ${byline(b)}`, b.id, [
        ...which(from),
        ...shelves,
      ]);
      return [
        'Moved.',
        ...keptFromOthers(b),
        ...shelves,
        takenOutAgain(b),
        ...b.editions.map((e) => editionLine(e, b)),
        `In the app: ${appLink.book(ctx, b.id)}`,
      ].join('\n');
    },
  );

  writeTool(
    env,
    'separate_edition',
    {
      title: 'Make an edition its own book',
      description:
        'Take an edition out of a book and make it a book of its own, with the title, authors and cover it had if it was one before. A book’s only edition can’t be taken out. ' +
        'Its read-along with an edition that stays is deleted for good, and when someone else sees it too, they won’t any more: then nothing is done until the user agreed to that. To undo it, use move_into_book, which doesn’t bring those back.',
      input: z.object({ edition_id: anId, code: agreedCode }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const b = await separateEdition(ctx, a.edition_id, async (now) => {
        const q = await askAboutSeparating(now, a.edition_id);
        if (q) mustAgree(env, 'separate_edition', a.code, q);
      });
      await noteChange(env, 'separate_edition', `Made ${byline(b)} a book of its own`, b.id);
      return `Done.\n${bookLine(b)}\nIn the app: ${appLink.book(ctx, b.id)}`;
    },
  );

  writeTool(
    env,
    'create_upload_link',
    {
      title: 'Get an upload link',
      description:
        'A link to send files to the Carrel server with your own HTTP client, such as curl. It works for an hour, for any number of files, and needs no token; keep it private. ' +
        'Each upload answers with an id; pass the ids to add_book, add_edition, add_chapter_audio, add_read_along or add_transcript within a day.',
      input: z.object({}),
      annotations: { ...ADDS, idempotentHint: true },
    },
    async () => {
      const { key, expiresAt } = signLink(ctx, who.tokenId, 'upload', '*');
      return [
        `${base(env)}/api/v1/uploads?k=${key}`,
        `Works until ${expiresAt}. Send each file as the raw request body and add its name as the name parameter:`,
        `curl -fsS -X POST -T "$FILE" --url-query "name=$(basename "$FILE")" "<link>"`,
        'The answer is JSON: {"id": "…", "name": "…", "sizeBytes": …, "sha256": "…"}',
        'A file that takes more than a minute to send may be cut off. Send it in pieces of a few MB instead, with the same k:',
        `1. POST ${base(env)}/api/v1/uploads/start with the JSON {"name": "…", "sizeBytes": …}. It answers with an id.`,
        '2. PUT each piece as the raw request body, in order, to /api/v1/uploads/<id>?at=<bytes sent before it>. After a failure, GET /api/v1/uploads/<id> and go on from its receivedBytes.',
        '3. POST /api/v1/uploads/<id>/finish. The answer is the same JSON as above.',
      ].join('\n');
    },
  );

  const work = async (
    w: LibraryWork,
    tool: string,
    id: string,
    summary: string,
    sctx: ServerContext,
  ) => {
    if (await isBigWork(ctx, w)) {
      const job = await startLibraryJob(ctx, w);
      await noteChange(env, tool, summary, id);
      return startedWork(env, sctx, job.id, job.label);
    }
    const r = await doLibraryWork(ctx, w);
    await noteChange(env, tool, summary, id);
    const e = await getEdition(ctx, r.editionId);
    const [book] = await summariesByIds(ctx, [id]);
    return [
      `${summary}.`,
      editionLine(e),
      whoSees(book, e),
      await laterChapters(ctx, r, e),
      `In the app: ${appLink.book(ctx, id)}`,
    ]
      .filter(Boolean)
      .join('\n');
  };

  writeTool(
    env,
    'add_book',
    {
      title: 'Add a book',
      description:
        'Add an uploaded file to the library as a book: one EPUB or PDF, or the audio files of one audiobook in order. ' +
        'Its title, author and cover come from the file. A file that’s already in the library is refused; one that belongs to a book already there (same title and author) joins it as an edition. When the user shares that book, the edition is hidden from others at first, and the answer says how to show it. ' +
        'To add something made from a book in the library, such as a narration or a rewrite, use add_edition. Large files are added in the background.',
      input: z.object({
        upload_ids: z.array(uploadId).min(1).max(2000),
        origin: z
          .enum(['user_file', 'made'])
          .default('user_file')
          .describe('user_file: it’s the user’s own file or a download; made: you wrote it'),
        model,
        cost_usd: cost,
      }),
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a, sctx) => {
      const w: LibraryWork = {
        op: 'add_book',
        req: {
          files: a.upload_ids,
          provenance: a.origin === 'made' ? provenanceFrom(env, a) : { madeBy: 'owner' },
          label: env.agent,
        },
      };
      if (await isBigWork(ctx, w)) {
        const job = await startLibraryJob(ctx, w);
        await noteChange(env, 'add_book', `Started ${job.label.replace(/^A/, 'a')}`);
        return startedWork(env, sctx, job.id, job.label);
      }
      const r = await doLibraryWork(ctx, w);
      const { bookId: id, newBook } = r.book!;
      const title = await liveTitle(env, id);
      await noteChange(
        env,
        'add_book',
        newBook ? `Added ${title}` : `Added an edition to ${title}`,
        id,
      );
      return addedText(ctx, r);
    },
  );

  writeTool(
    env,
    'update_book',
    {
      title: 'Correct a book’s details',
      description:
        'Change a book’s title, authors, year or description, for example when the file it came from had them wrong. ' +
        'Only what you pass changes. Use details you know are right, from the book itself or a source; don’t guess.',
      input: z.object({
        book_id: bookId,
        title: PatchBookRequest.shape.title,
        authors: z
          .array(z.string().trim().min(1).max(200))
          .min(1)
          .max(20)
          .optional()
          .describe('All its authors, in order; replaces the current list'),
        year: PatchBookRequest.shape.year.describe(
          'Year the book was first published; null clears it',
        ),
        description: PatchBookRequest.shape.description.describe('Plain text; null clears it'),
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const req: PatchBookRequest = {};
      if (a.title !== undefined) req.title = a.title;
      if (a.authors !== undefined) req.authors = a.authors;
      if (a.year !== undefined) req.year = a.year;
      if (a.description !== undefined) req.description = a.description;
      const fields = Object.keys(req);
      if (!fields.length)
        throw badRequest('Say what to change: title, authors, year or description.');
      const b = await patchBook(ctx, a.book_id, req);
      await noteChange(
        env,
        'update_book',
        `Changed the ${fields.join(', ').replace(/, (\w+)$/, ' and $1')} of ${quoted(b.title)}`,
        b.id,
      );
      return `Saved.\n${bookLine(b)}${b.description ? `\nDescription: ${plain(b.description, 500)}` : ''}`;
    },
  );

  writeTool(
    env,
    'add_edition',
    {
      title: 'Add an edition',
      description:
        'Add uploaded files to a book as a new edition: one EPUB or PDF, or the audio files of an audiobook in order. ' +
        'The other editions stay as they are. Only the user sees it, on their own shared book and on someone else’s. With share_with_everyone on the user’s shared book, nothing is added until they agreed that everyone here gets it. Large audiobooks are added in the background.',
      input: z.object({
        book_id: bookId,
        files: z
          .array(
            z.object({
              upload_id: uploadId,
              title: z
                .string()
                .trim()
                .min(1)
                .max(500)
                .optional()
                .describe('Chapter or track title'),
            }),
          )
          .min(1)
          .max(2000),
        title: z.string().trim().min(1).max(500).optional(),
        narrators: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
        chapter_audio: z
          .boolean()
          .default(false)
          .describe(
            'Each audio file is one chapter, so a chapter can later be replaced on its own',
          ),
        made_from_edition_id: anId
          .optional()
          .describe('The edition it was made from, e.g. the ebook a narration reads'),
        origin: z
          .enum(['made', 'user_file'])
          .default('made')
          .describe('made: you made it; user_file: it’s the user’s own file, e.g. one they bought'),
        extent,
        preferred: z.boolean().optional().describe('Open this edition from now on'),
        share_with_everyone: shareWithEveryone,
        code: agreedCode,
        ...audioProvenance,
      }),
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a, sctx) => {
      const title = await liveTitle(env, a.book_id);
      const agreed = await askToShareNew(env, a);
      return work(
        {
          op: 'add_edition',
          bookId: a.book_id,
          req: {
            ...(agreed ? { share: true } : {}),
            files: a.files.map((f) => ({
              upload: f.upload_id,
              ...(f.title ? { title: f.title } : {}),
            })),
            provenance: a.origin === 'user_file' ? { madeBy: 'owner' } : provenanceFrom(env, a),
            ...(a.title ? { title: a.title } : {}),
            ...(a.narrators ? { narrators: a.narrators } : {}),
            ...(a.chapter_audio ? { chapterAudio: true } : {}),
            ...(a.made_from_edition_id ? { sourceEditionId: a.made_from_edition_id } : {}),
            ...(a.preferred !== undefined ? { preferred: a.preferred } : {}),
            ...(a.extent ? { extent: a.extent } : {}),
          },
        },
        'add_edition',
        a.book_id,
        `Added an edition to ${title}`,
        sctx,
      );
    },
  );

  writeTool(
    env,
    'add_chapter_audio',
    {
      title: 'Add or replace chapter audio',
      description:
        'Add chapters to an audiobook, or replace one chapter’s audio (the old audio is kept until the user removes it). ' +
        'Read-along, the transcript and the listening place move to the new times. ' +
        'When others see the audiobook, nothing is added until the user agreed to that, once for each audiobook: send the same code with its later chapters.',
      input: z.object({
        edition_id: anId.describe('An audiobook edition'),
        chapters: z
          .array(
            z.object({
              upload_id: uploadId,
              title: z.string().trim().min(1).max(500).optional(),
              replace: z
                .number()
                .int()
                .min(1)
                .optional()
                .describe('Replace the audio file with this number (from 1)'),
              insert_before: z
                .number()
                .int()
                .min(1)
                .optional()
                .describe('Insert before the file with this number; default is the end'),
            }),
          )
          .min(1)
          .max(2000),
        code: agreedCode,
        ...audioProvenance,
      }),
      // Adds: a recording it replaces is kept until the user removes it, and get_download_links has it, so it can be put
      // back. As something that asks every time, a narration would stop at each of its chapters.
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a, sctx) => {
      const e = await seeEdition(ctx, a.edition_id);
      const q = await askAboutChapters(ctx, a.edition_id);
      if (q) mustAgree(env, 'add_chapter_audio', a.code, q);
      const provenance = provenanceFrom(env, a);
      // The cost is for all of them together, and each chapter keeps its own.
      if (provenance.costUsd) provenance.costUsd /= a.chapters.length;
      return work(
        {
          op: 'add_chapter_audio',
          editionId: a.edition_id,
          // (If others see it only by the time it's added, it isn't: `addSegments`.)
          agreed: !!q,
          req: {
            segments: a.chapters.map((c) => ({
              upload: c.upload_id,
              provenance,
              ...(c.title ? { title: c.title } : {}),
              ...(c.replace ? { replace: c.replace - 1 } : {}),
              ...(c.insert_before ? { at: c.insert_before - 1 } : {}),
            })),
          },
        },
        'add_chapter_audio',
        e.book_id,
        `Added audio for ${count(a.chapters.length, 'chapter')}`,
        sctx,
      );
    },
  );

  writeTool(
    env,
    'add_read_along',
    {
      title: 'Add read-along data',
      description:
        'Sync an audiobook with an ebook of the same book, so the text is highlighted while it plays. Upload a JSON file: ' +
        '{"granularity": "phrase" or "paragraph", "coverage": 0–1 (share of the text synced), "spans": [{"href", "para", "start"?, "end"?, "startMs", "endMs"}]}. ' +
        'href and para are the ebook’s document and paragraph index (from 0) in it; start and end are character offsets for phrases; times are whole-audiobook.',
      input: z.object({
        audiobook_edition_id: anId,
        ebook_edition_id: anId,
        upload_id: uploadId,
        ...audioProvenance,
      }),
      // Adds: earlier versions are kept.
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a) => {
      const doc = check(
        PutAlignmentRequest.omit({ ebookEditionId: true, provenance: true }),
        jsonOf(await uploadText(env, a.upload_id)),
      );
      const d = await putAlignment(ctx, a.audiobook_edition_id, {
        ...doc,
        ebookEditionId: a.ebook_edition_id,
        provenance: provenanceFrom(env, a),
      });
      await discardUpload(ctx, a.upload_id);
      await noteChange(env, 'add_read_along', 'Added read-along', d.bookId);
      return `Added read-along with ${count(doc.spans.length, 'span')} (version ${d.version}).\nIn the app: ${appLink.book(ctx, d.bookId)}`;
    },
  );

  writeTool(
    env,
    'add_transcript',
    {
      title: 'Add a transcript',
      description:
        'Add a transcript to an audiobook, so it can be searched and read. Upload an SRT or WebVTT file, or JSON: ' +
        '{"language"?, "segments": [{"startMs", "endMs", "text", "speaker"?, "wordsMs"?}]}. Times are whole-audiobook; ' +
        'wordsMs is when each whitespace-separated word of text starts, in ms from the line’s start (it makes read-along exact). ' +
        'It replaces a transcript that’s already there, so include every line.',
      input: z.object({
        audiobook_edition_id: anId,
        upload_id: uploadId,
        language: z.string().max(20).optional().describe('e.g. "en"'),
        ...audioProvenance,
      }),
      // Adds: earlier versions are kept.
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a) => {
      const raw = await uploadText(env, a.upload_id);
      const doc = check(
        PutTranscriptRequest.omit({ provenance: true }),
        /^\s*\{/.test(raw) ? jsonOf(raw) : { segments: parseCaptions(raw) },
      );
      const language = a.language ?? doc.language;
      const d = await putTranscript(ctx, a.audiobook_edition_id, {
        segments: doc.segments,
        ...(language ? { language } : {}),
        provenance: provenanceFrom(env, a),
      });
      await discardUpload(ctx, a.upload_id);
      await noteChange(env, 'add_transcript', 'Added a transcript', d.bookId);
      return `Added the transcript: ${count(doc.segments.length, 'line')} (version ${d.version}). read_text and search_library now cover this audiobook.`;
    },
  );

  // ---------------------------------------------------------------- server work
  ownerTool(
    env,
    'scan_library',
    {
      title: 'Scan for new books',
      description:
        'Look in the source folders for new books and add them. Runs in the background; the result names what was added. To add a file you have, use add_book.',
      input: z.object({}),
      annotations: { ...ADDS, idempotentHint: true },
    },
    async (_a, sctx) => {
      const job = await requestScan(ctx);
      await noteChange(env, 'scan_library', 'Started a scan for new books');
      return startedWork(env, sctx, job.id, job.label);
    },
  );

  ownerTool(
    env,
    'back_up',
    {
      title: 'Back up now',
      description:
        'Back up the library’s database (places, flashcards, notes, settings). Runs in the background. ' +
        `The newest ${KEEP_MANUAL} backups made this way are kept, and older ones are deleted.`,
      input: z.object({}),
      // Only so many made by hand are kept, so this can delete the oldest.
      annotations: { ...REPLACES, idempotentHint: false },
    },
    async (_a, sctx) => {
      const b = await requestBackup(ctx);
      await noteChange(env, 'back_up', 'Started a backup');
      return startedWork(env, sctx, b.id, 'Backing up');
    },
  );
}

/** “Persuasion”; refuses books that don't exist or are in the trash. */
async function liveTitle(env: ToolEnv, id: string): Promise<string> {
  const b = await bookDetail(env.ctx, id);
  return quoted(b.title);
}

const shareWithEveryone = z
  .boolean()
  .default(false)
  .describe(
    'Only on a book the user shares, when they want everyone on this server to get what is added. Without it only the user sees that.',
  );

/** What joining left that only the user sees, on a book they share. */
const keptFromOthers = (b: BookDetail): string[] =>
  b.shared && b.editions.some((e) => e.hidden && !e.addedBy)
    ? [
        'The user shares this book. The files marked hidden are seen only by them; to show one: set_edition_sharing with to: show.',
      ]
    : [];

/**
 * Sharing a new edition of a book that the user shares, when they were asked to: answers whether they agreed. That is
 * asked for each edition, and counts for the chapters it gets later too (`laterChapters`).
 */
async function askToShareNew(
  env: ToolEnv,
  a: {
    book_id: string;
    title?: string;
    files: { upload_id: string }[];
    share_with_everyone: boolean;
    code?: string;
  },
): Promise<boolean> {
  if (!a.share_with_everyone) return false;
  const [book] = await summariesByIds(env.ctx, [a.book_id]);
  if (!book?.shared || book.sharedBy) return false;
  const uploads = a.files.map((f) => f.upload_id);
  const name =
    a.title ?? (uploads.length === 1 ? (await getUpload(env.ctx, uploads[0]!)).name : '');
  const what = [
    name ? quoted(name) : 'A new edition',
    uploads.length > 1 ? `(${count(uploads.length, 'file')})` : '',
  ].filter(Boolean);
  mustAgree(env, 'add_edition', a.code, {
    about: [book.id, uploads],
    words: [
      `You share ${byline(book)}. ${what.join(' ')} is added to it for everyone on this server to see too: they can read, listen to and download it, with what is added to it later.`,
      `You can hide or remove it again. ${STAYS_WITH_THEM}`,
    ],
  });
  return true;
}

const MAX_DATA_FILE = 100 * 1024 * 1024;
async function uploadText(env: ToolEnv, id: string): Promise<string> {
  const up = await getUpload(env.ctx, id);
  if (up.sizeBytes > MAX_DATA_FILE) throw badRequest('That file is too large.', 'too_large');
  return readFile(up.path, 'utf8');
}

function jsonOf(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw badRequest('The uploaded file isn’t valid JSON.', 'invalid_json');
  }
}

function check<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const why = r.error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join('.') || 'file'}: ${i.message}`)
    .join('; ');
  throw badRequest(`The uploaded file doesn’t have the expected shape. ${why}`, 'bad_file');
}
