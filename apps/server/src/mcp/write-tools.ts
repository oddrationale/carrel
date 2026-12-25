import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  type BookDetail,
  type BookSummary,
  CreateDerivedRequest,
  PatchBookRequest,
  PatchEditionRequest,
  PutAlignmentRequest,
  PutTranscriptRequest,
  type CreateCardRequest,
  type DerivedScope,
  type Provenance,
  SHELF_ADD_MAX,
} from '@carrel/shared';
import { seeBook, seeEdition } from '../services/access.js';
import {
  audiobookChapters,
  bookDetail,
  getEdition,
  inViewersBook,
  summariesByIds,
} from '../services/books.js';
import {
  addToShelf,
  createShelf,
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
import { signLink } from '../services/tokens.js';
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
  askAboutChapters,
  askAboutJoining,
  askAboutSeparating,
  byline,
  mustAgree,
  named,
  STAYS_WITH_THEM,
  toUndoJoining,
  which,
} from './agree.js';
import {
  bookLine,
  count,
  editionLine,
  kindLabel,
  percent,
  plain,
  quoted,
  theShelf,
} from './format.js';
import { idOf } from './ids.js';
import {
  ADDS,
  given,
  mustNotHave,
  noteChange,
  ownerTool,
  provenanceFrom,
  REPLACES,
  startedWork,
  writeTool,
  type ProvenanceArgs,
  type ToolEnv,
} from './env.js';
import { base, bookId, anId } from './read-tools.js';
import type { ServerContext } from '@modelcontextprotocol/server';

const model = z.string().max(200).optional().describe('Your own model id');
const cost = z
  .number()
  .min(0)
  .optional()
  .describe('What paid services charged for it, in US dollars. Leave out when nothing was paid');
const audioProvenance = {
  model: z.string().max(200).optional().describe('The model that made it'),
  service: z.string().max(100).optional().describe('Where it ran, e.g. "openrouter"'),
  provider: z.string().max(100).optional().describe('Who made the model'),
  voice: z.string().max(200).optional().describe('Voice id'),
  voice_name: z.string().max(200).optional(),
  cost_usd: cost,
  note: z.string().max(2000).optional(),
};
const extent = z
  .enum(['full', 'excerpt', 'adaptation', 'companion'])
  .optional()
  .describe(
    'How much of the book it is. excerpt: a part, such as one chapter read aloud (full once the rest is added); ' +
      'adaptation: rewritten or condensed; companion: goes with the book, such as a workbook. ' +
      'Only the full book has the reader’s place and opens by default',
  );
const title = z.string().trim().min(1).max(500).optional();
const narrators = z.array(z.string().trim().min(1).max(200)).max(20).optional();
const uploadId = anId.describe('The id that the upload answered with');

interface AudioText extends ProvenanceArgs {
  audiobook_edition_id: string;
  upload_id: string;
  language?: string | undefined;
}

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
        ids.length ? `card_ids: ${ids.map((id) => idOf('card', id)).join(', ')}` : '',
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
        card_id: anId.describe('A card_id from get_study_material'),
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

  const findShelf = async (id: string) => {
    const s = (await listShelves(ctx)).find((x) => x.id === id);
    if (!s) throw notFound('Shelf not found.');
    return s;
  };
  const shelfId = anId.describe('A shelf_id from library_overview');
  const shelfBooks = z.array(anId).min(1).max(SHELF_ADD_MAX);

  const makeShelf = async (name: string, shared: boolean, bookIds: string[]) => {
    const s = await createShelf(ctx, name, shared, bookIds);
    const made = `Made ${theShelf(s)}${s.bookCount ? ` with ${count(s.bookCount, 'book')}` : ''}`;
    await noteChange(env, 'create_shelf', made);
    return [
      `${made}. shelf_id: ${idOf('shelf', s.id)}`,
      s.shared
        ? 'Everyone on this server sees it, and can put shared books on it and take them off. Only the user and whoever runs the server can rename or delete it.'
        : 'Only the user sees it.',
    ].join('\n');
  };

  writeTool(
    env,
    'add_to_shelf',
    {
      title: 'Put books on a shelf',
      description:
        'Put books on a shelf, or make a new one, empty or with books. A shelf is the user’s own, which only they see, or one of the shared library, which everyone here sees: ' +
        'make one of those only when the user asked for it. It takes only books that are shared.',
      input: z.object({
        shelf_id: shelfId.optional(),
        new_shelf: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe('Instead of shelf_id: the name of the shelf to make'),
        shared: z.boolean().optional().describe('true: the new shelf is one everyone here sees'),
        book_ids: shelfBooks.optional(),
      }),
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a) => {
      if (!a.shelf_id === !a.new_shelf)
        throw badRequest('Send the shelf_id of a shelf that’s there, or the name of a new_shelf.');
      if (a.new_shelf) return makeShelf(a.new_shelf, a.shared ?? false, a.book_ids ?? []);
      mustNotHave(
        { shared: a.shared },
        'Only a new shelf can be made shared, not one that’s there already.',
      );
      if (!a.book_ids) throw badRequest('Say which books: book_ids.');
      const { shelf, added } = await addToShelf(ctx, a.shelf_id!, ...a.book_ids);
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

  const renamed = async (id: string, name: string) => {
    const was = await findShelf(id);
    const s = await renameShelf(ctx, id, name);
    if (s.name === was.name) return `The shelf is already called ${quoted(s.name)}.`;
    const did = `Renamed ${theShelf(was)} to ${quoted(s.name)}`;
    await noteChange(env, 'rename_shelf', did);
    return `${did}.`;
  };
  const takenOff = async (id: string, bookIds: string[]) => {
    const shelf = await findShelf(id);
    const removed = await removeFromShelf(ctx, id, ...bookIds);
    // (The same for a book that the user can't see: this doesn't say that it exists.)
    const others = new Set(bookIds).size - removed.length;
    const notOnIt = `${count(others, 'book')} ${others === 1 ? 'wasn’t' : 'weren’t'} on it.`;
    if (!removed.length) return `Nothing changed on ${theShelf(shelf)}: ${notOnIt}`;
    const took = `Took ${count(removed.length, 'book')} off ${theShelf(shelf)}`;
    await noteChange(env, 'remove_from_shelf', took, removed.length === 1 ? removed[0] : undefined);
    return `${took}.${others ? ` ${notOnIt}` : ''}`;
  };

  writeTool(
    env,
    'change_shelf',
    {
      title: 'Rename a shelf or take books off it',
      description:
        'Give a shelf another name, or take books off it; they stay in the library. On a shelf of the shared library everyone sees that, and only the user who made it or runs the server can rename it.',
      input: z.object({
        shelf_id: shelfId,
        name: z.string().trim().min(1).max(200).optional().describe('Its new name'),
        remove_book_ids: shelfBooks.optional(),
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      if (!a.name && !a.remove_book_ids)
        throw badRequest('Say what to change: its name, or remove_book_ids.');
      // (The name first: that can be refused.)
      const did = [];
      if (a.name) did.push(await renamed(a.shelf_id, a.name));
      if (a.remove_book_ids) did.push(await takenOff(a.shelf_id, a.remove_book_ids));
      return did.join('\n');
    },
  );

  // ---------------------------------------------------------------- summaries and notes
  const chaptersOf = {
    from_chapter: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('First chapter it covers, by its number. Leave out for the whole book'),
    to_chapter: z.number().int().min(1).optional().describe('Last one; defaults to from_chapter'),
    spoiler_free: z
      .boolean()
      .optional()
      .describe('It gives nothing away, so it’s shown however far the reader is'),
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

  /** A new version of notes that are there. */
  const rewritten = async (a: {
    item_id: string;
    markdown: string;
    title?: string | undefined;
    model?: string | undefined;
    cost_usd?: number | undefined;
    code?: string | undefined;
  }) => {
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
      throw asQuestion(e, 'save_notes', a.code);
    });
    if (!readByOthers)
      await noteChange(
        env,
        'update_notes',
        `Saved a new version of ${quoted(d.title)}${d.title === before.title ? '' : `, which was called ${quoted(before.title)}`}`,
        d.bookId,
      );
    return `Saved version ${d.version} of ${quoted(d.title)}.\nRead it: ${appLink.item(ctx, d.bookId, d.id)}`;
  };

  writeTool(
    env,
    'save_notes',
    {
      title: 'Save a summary or notes',
      description:
        'Save something you wrote about a book (a summary, chapter notes, a study guide) as Markdown, so the user can read it in the app. ' +
        'Say which chapters it covers: the app hides notes about chapters the reader hasn’t reached. ' +
        'To redo notes, send only their item_id and the new text, without the book and chapters: the old version is kept, and the user can go back to it. ' +
        'When the user shares them with others, those get the new version, so then nothing is saved at first: call it without a code before you ask the user, and the answer is what to show them.',
      input: z.object({
        book_id: anId.optional().describe('For new notes only'),
        item_id: anId
          .optional()
          .describe('For notes to redo, instead of book_id, kind and chapters'),
        kind: CreateDerivedRequest.shape.kind
          .optional()
          .describe('summary, chapter_notes, study_guide or another short name in lower_case'),
        title: z.string().trim().min(1).max(500).optional().describe('e.g. "Chapter 3: notes"'),
        markdown: z.string().min(1).max(500_000),
        edition_id: anId.optional().describe('The edition you read; defaults to the ebook'),
        ...chaptersOf,
        model,
        cost_usd: cost,
        code: agreedCode,
      }),
      // Adds: the version before stays, and the app opens it. A title it had is in Recent changes.
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a) => {
      if (a.item_id) {
        const { book_id, kind, edition_id, from_chapter, to_chapter, spoiler_free } = a;
        mustNotHave(
          { book_id, kind, edition_id, from_chapter, to_chapter, spoiler_free },
          'With an item_id, those notes get a new version, about the same book and chapters as before. For another book or other chapters, save new notes without an item_id.',
        );
        return rewritten({ ...a, item_id: a.item_id });
      }
      const { book_id, kind, title } = a;
      if (!book_id || !kind || !title)
        throw badRequest('New notes need a book_id, a kind and a title.');
      mustNotHave({ code: a.code }, 'New notes need no code: only the user sees them.');
      const c = await coverage(book_id, { ...a, spoiler_free: a.spoiler_free ?? false });
      const d = await createDerived(ctx, book_id, {
        kind,
        title,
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
        book_id,
      );
      return `Saved ${quoted(d.title)}.\nRead it: ${appLink.item(ctx, book_id, d.id)}\nitem_id: ${idOf('note', d.id)}`;
    },
  );

  // ---------------------------------------------------------------- editions and files

  const joined = async (a: {
    book_id: string;
    from_book_ids: string[];
    as: 'companion' | 'excerpt' | 'adaptation' | 'same_book';
    share: boolean;
    code?: string | undefined;
  }) => {
    const ids = [...new Set(a.from_book_ids)];
    for (const id of [a.book_id, ...ids]) await seeBook(ctx, id);
    const from = await summariesByIds(ctx, ids);
    let shelves: string[] = [];
    const b = await moveIntoBook(ctx, a.book_id, ids, {
      as: a.as === 'same_book' ? 'full' : a.as,
      share: a.share,
      check: async (now) => {
        const j = await askAboutJoining(now, ids, a.book_id, a.as, a.share);
        shelves = j.shelves;
        if (j.question) mustAgree(env, 'move_files', a.code, j.question);
        else if (a.share) mustBeShared((await summariesByIds(now, [a.book_id]))[0]);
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
      toUndoJoining,
      ...b.editions.map((e) => editionLine(e, b)),
    ].join('\n');
  };
  const separated = async (id: string, code: string | undefined) => {
    const b = await separateEdition(ctx, id, async (now) => {
      const q = await askAboutSeparating(now, id);
      if (q) mustAgree(env, 'move_files', code, q);
    });
    await noteChange(env, 'separate_edition', `Made ${byline(b)} a book of its own`, b.id);
    return `Done.\n${bookLine(b)}`;
  };

  writeTool(
    env,
    'move_files',
    {
      title: 'Join books, or take a file out of one',
      description:
        'With book_id and from_book_ids: joins books that are in the library on their own into the one they belong to, such as a workbook that goes with a book (companion) or the same book in another format (same_book). ' +
        'Their files, places, flashcards and notes move along; the answer says what happens on shelves. ' +
        'Into a shared book, what only the user could see stays hidden from others, unless share_with_everyone. ' +
        'With edition_id: takes that file out of its book again, as a book of its own with the notes made only from it. The other notes and the flashcards stay, and its read-along with a file that stays is deleted. ' +
        'When something is lost or others see more or less by it, nothing is done until the user agreed.',
      input: z.object({
        book_id: anId.optional().describe('The book to join them into'),
        from_book_ids: z.array(anId).min(1).max(100).optional(),
        as: z
          .enum(['companion', 'excerpt', 'adaptation', 'same_book'])
          .optional()
          .describe('What they are to the book'),
        share_with_everyone: shareWithEveryone,
        edition_id: anId.optional().describe('The file to take out'),
        code: agreedCode,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const { book_id, from_book_ids, as, share_with_everyone, edition_id, code } = a;
      if (edition_id) {
        mustNotHave(
          { book_id, from_book_ids, as, share_with_everyone: share_with_everyone || undefined },
          'To take a file out, send only its edition_id. To join books, leave that out instead.',
        );
        return separated(edition_id, code);
      }
      if (!book_id || !from_book_ids || !as)
        throw badRequest(
          'To join books, send book_id, from_book_ids and as. To take a file out of a book, send its edition_id.',
        );
      return joined({ book_id, from_book_ids, as, share: share_with_everyone ?? false, code });
    },
  );

  writeTool(
    env,
    'create_upload_link',
    {
      title: 'Get an upload link',
      description:
        'A link to send files to Carrel with your own HTTP client, such as curl. It works for an hour, for any number of files, without a token: keep it private. ' +
        'Each upload answers with an id for add_book, add_chapter_audio or add_transcript_or_read_along, good for a day.',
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
    return [`${summary}.`, editionLine(e), whoSees(book, e), await laterChapters(ctx, r, e)]
      .filter(Boolean)
      .join('\n');
  };

  const newBook = async (w: LibraryWork & { op: 'add_book' }, sctx: ServerContext) => {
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
  };

  writeTool(
    env,
    'add_book',
    {
      title: 'Add a book or an edition',
      description:
        'Add uploaded files: one EPUB or PDF, or the audio files of one audiobook in order. ' +
        'Without book_id, as a book: its title, author and cover come from the file. A file that’s already in the library is refused, and one that belongs to a book already there (same title and author) joins it. ' +
        'With book_id, as another edition of that book, such as a narration or a rewrite you made; the other editions stay as they are. ' +
        'Only the user sees it, on their own shared book and on someone else’s. With share_with_everyone on the user’s shared book, nothing is added until they agreed that everyone here gets it. Large files are added in the background.',
      input: z.object({
        files: z
          .array(
            z.strictObject({
              upload_id: uploadId,
              title: title.describe('Of a chapter or track'),
            }),
          )
          .min(1)
          .max(2000),
        origin: z
          .enum(['user_file', 'made'])
          .describe('user_file: the user’s own file or a download; made: you made it'),
        book_id: anId.optional().describe('The rest is only for an edition of this book'),
        title,
        narrators,
        extent,
        chapter_audio: z
          .boolean()
          .optional()
          .describe('Each audio file is one chapter, so it can be replaced on its own'),
        made_from_edition_id: anId.optional().describe('E.g. the ebook that a narration reads'),
        preferred: z.boolean().optional().describe('Open it by default from now on'),
        share_with_everyone: shareWithEveryone,
        code: agreedCode,
        ...audioProvenance,
      }),
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a, sctx) => {
      const { model, service, provider, voice, voice_name, cost_usd, note } = a;
      if (a.origin === 'user_file')
        mustNotHave(
          { model, service, provider, voice, voice_name, cost_usd, note },
          'Only what you made (origin: made) has a record of how.',
        );
      const provenance: Provenance =
        a.origin === 'made' ? provenanceFrom(env, a) : { madeBy: 'owner' };
      const files = a.files.map((f) => ({ upload: f.upload_id, ...given({ title: f.title }) }));
      const { title, narrators, extent, chapter_audio, made_from_edition_id, preferred } = a;
      const share = a.share_with_everyone ?? false;
      const more = given({
        title,
        narrators,
        extent,
        chapter_audio,
        made_from_edition_id,
        preferred,
      });
      const { book_id } = a;
      if (!book_id) {
        mustNotHave(
          {
            ...more,
            ...(files.some((f) => f.title) ? { 'file titles': true } : {}),
            share_with_everyone: share || undefined,
            code: a.code,
          },
          'A new book has its details from the file, and only the user sees it. For an edition of a book that’s there, send its book_id. A new book’s details can be corrected with update_details afterwards.',
        );
        const req = {
          files: files.map((f) => f.upload),
          provenance,
          label: env.agent,
        };
        return newBook({ op: 'add_book', req }, sctx);
      }
      // An ebook has no tracks: what its file is called is what the edition is.
      const [first] = files;
      if (
        !title &&
        first!.title &&
        (await isOneEbook(
          env,
          files.map((f) => f.upload),
        ))
      )
        more.title = first!.title;
      const book = await liveTitle(env, book_id);
      const agreed = await askToShareNew(env, { ...a, book_id, title: more.title, share });
      const { chapter_audio: chapterAudio, made_from_edition_id: sourceEditionId, ...rest } = more;
      return work(
        {
          op: 'add_edition',
          bookId: book_id,
          req: {
            ...(agreed ? { share: true } : {}),
            files,
            provenance,
            ...rest,
            ...(chapterAudio ? { chapterAudio } : {}),
            ...given({ sourceEditionId }),
          },
        },
        'add_edition',
        book_id,
        `Added an edition to ${book}`,
        sctx,
      );
    },
  );

  const changedBook = async (id: string, req: PatchBookRequest) => {
    const b = await patchBook(ctx, id, req);
    await noteChange(
      env,
      'update_book',
      `Changed the ${Object.keys(req)
        .join(', ')
        .replace(/, (\w+)$/, ' and $1')} of ${quoted(b.title)}`,
      b.id,
    );
    return `Saved.\n${bookLine(b)}${b.description ? `\nDescription: ${plain(b.description, 500)}` : ''}`;
  };
  const changedEdition = async (id: string, req: PatchEditionRequest) => {
    const e = await patchEdition(ctx, id, req);
    await noteChange(env, 'update_edition', `Changed the edition ${quoted(e.title)}`, e.bookId);
    return `Saved. ${editionLine(e)}`;
  };

  writeTool(
    env,
    'update_details',
    {
      title: 'Correct a book’s or edition’s details',
      description:
        'Change what is known about a book (title, authors, year, description), or about one of its editions (title, narrators, whether it opens by default, how much of the book it is). ' +
        'Only what you pass changes. Use details you know are right, from the book itself or a source; don’t guess.',
      input: z.object({
        book_id: anId.optional().describe('Either this'),
        edition_id: anId.optional().describe('or this'),
        title: PatchBookRequest.shape.title,
        authors: z
          .array(z.string().trim().min(1).max(200))
          .min(1)
          .max(20)
          .optional()
          .describe('Of a book: all of them, in order'),
        year: PatchBookRequest.shape.year.describe(
          'Of a book: when it first came out; null clears it',
        ),
        description: PatchBookRequest.shape.description.describe(
          'Of a book: plain text; null clears it',
        ),
        narrators,
        preferred: z
          .boolean()
          .optional()
          .describe('Of an edition: true opens this one; false lets Carrel choose again'),
        extent,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async ({ book_id, edition_id, title, ...a }) => {
      if (!book_id === !edition_id)
        throw badRequest('Send a book_id or an edition_id, one of them.');
      const { authors, year, description, narrators, preferred, extent } = a;
      const [ofBook, ofEdition] = [
        given({ authors, year, description }),
        given({ narrators, preferred, extent }),
      ];
      const other = Object.keys(book_id ? ofEdition : ofBook);
      if (other.length)
        throw badRequest(
          book_id
            ? `Only an edition has ${other.join(' and ')}: send its edition_id instead of the book_id.`
            : `Only the book has ${other.join(' and ')}: send its book_id instead of the edition_id.`,
        );
      const req = { ...given({ title }), ...(book_id ? ofBook : ofEdition) };
      if (!Object.keys(req).length) throw badRequest('Say what to change.');
      return book_id ? changedBook(book_id, req) : changedEdition(edition_id!, req);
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
        'When others see the audiobook, the user is asked first, once: send the same code with its later chapters.',
      input: z.object({
        edition_id: anId.describe('The audiobook'),
        chapters: z
          .array(
            z.strictObject({
              upload_id: uploadId,
              title,
              replace: z
                .number()
                .int()
                .min(1)
                .optional()
                .describe('The number of the audio file it replaces, from 1'),
              insert_before: z
                .number()
                .int()
                .min(1)
                .optional()
                .describe('The number of the file it goes before; default is the end'),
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
      if (a.chapters.some((c) => c.replace && c.insert_before))
        throw badRequest(
          'A chapter replaces a file or goes before one. Send replace or insert_before, one of them.',
        );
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

  const readAlong = async (a: AudioText, ebook: string) => {
    const doc = check(
      PutAlignmentRequest.omit({ ebookEditionId: true, provenance: true }),
      jsonOf(await uploadText(env, a.upload_id)),
    );
    const d = await putAlignment(ctx, a.audiobook_edition_id, {
      ...doc,
      ebookEditionId: ebook,
      provenance: provenanceFrom(env, a),
    });
    await discardUpload(ctx, a.upload_id);
    await noteChange(env, 'add_read_along', 'Added read-along', d.bookId);
    return [
      `Added read-along with ${count(doc.spans.length, 'span')} (version ${d.version}): ${percent(doc.coverage)} of the ebook’s text synced.`,
      await highlightedChapters(d.bookId, a.audiobook_edition_id, doc.spans),
    ]
      .filter(Boolean)
      .join('\n');
  };
  const highlightedChapters = async (
    book: string,
    audio: string,
    spans: { startMs: number; endMs: number }[],
  ) => {
    const chapters = (await audiobookChapters(ctx, book, audio))?.chapters ?? [];
    if (!chapters.length) return '';
    const without = chapters.filter(
      (c) => !spans.some((s) => s.startMs < c.endMs && s.endMs > c.startMs),
    );
    const some = `Highlights in ${chapters.length - without.length} of ${count(chapters.length, 'audiobook chapter')}`;
    if (!without.length) return `${some}.`;
    const named = without.slice(0, 8).map((c) => quoted(c.title));
    const more = without.length - named.length;
    return `${some}; none in ${named.join(', ')}${more ? ` and ${more} more` : ''}.`;
  };
  const transcript = async (a: AudioText) => {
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
  };

  writeTool(
    env,
    'add_transcript_or_read_along',
    {
      title: 'Add a transcript or read-along',
      description:
        'Add an uploaded transcript or read-along file to an audiobook. One that the user uploaded is ready to add: its upload_id is enough. ' +
        'It takes the place of what’s there, so it has to hold everything; times are of the whole audiobook, in ms. ' +
        'transcript, to search and read it: SRT, WebVTT, or JSON {"language"?, "segments": [{"startMs", "endMs", "text", "speaker"?, "wordsMs"?}]}, where wordsMs is when each word starts, from the segment’s start. ' +
        'read_along, to highlight an ebook while it plays: JSON {"granularity": "phrase" or "paragraph", "coverage": 0–1, "spans": [{"href", "para", "start"?, "end"?, "startMs", "endMs"}]}, where href and para (from 0) are the ebook’s document and paragraph, and start and end are characters in it.',
      input: z.object({
        kind: z.enum(['transcript', 'read_along']),
        audiobook_edition_id: anId,
        ebook_edition_id: anId.optional().describe('For read_along'),
        upload_id: uploadId,
        language: z.string().max(20).optional().describe('Of a transcript, e.g. "en"'),
        ...audioProvenance,
      }),
      // Adds: earlier versions are kept.
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a) => {
      if (a.kind === 'transcript') {
        mustNotHave(
          { ebook_edition_id: a.ebook_edition_id },
          'A transcript is of the audiobook only.',
        );
        return transcript(a);
      }
      if (!a.ebook_edition_id) throw badRequest('Read-along needs an ebook_edition_id too.');
      mustNotHave({ language: a.language }, 'Only a transcript has a language.');
      return readAlong(a, a.ebook_edition_id);
    },
  );

  // ---------------------------------------------------------------- server work
  ownerTool(
    env,
    'run_server_job',
    {
      title: 'Scan for new books, or back up',
      description:
        'scan: look in the source folders for new books and add them; to add a file you have, use add_book. ' +
        `backup: back up the database (places, flashcards, notes, settings). The newest ${KEEP_MANUAL} made this way are kept. Runs in the background.`,
      input: z.object({ job: z.enum(['scan', 'backup']) }),
      // Only so many backups made by hand are kept, so this can delete the oldest.
      annotations: { ...REPLACES, idempotentHint: false },
    },
    async (a, sctx) => {
      if (a.job === 'scan') {
        const job = await requestScan(ctx);
        await noteChange(env, 'scan_library', 'Started a scan for new books');
        return startedWork(env, sctx, job.id, job.label);
      }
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
  .optional()
  .describe(
    'Only on a book the user shares, when they want everyone on this server to get what is added. Without it only the user sees that',
  );

/** Refuses share_with_everyone where it would do nothing. */
function mustBeShared(book: BookSummary | undefined): void {
  if (book && (!book.shared || book.sharedBy))
    throw badRequest(
      'The user doesn’t share this book, so only they see what is added. Nothing was done. Send it again without share_with_everyone.',
    );
}

/** What joining left that only the user sees, on a book they share. */
const keptFromOthers = (b: BookDetail): string[] =>
  b.shared && b.editions.some((e) => e.hidden && !e.addedBy)
    ? [
        'The user shares this book. The files marked hidden are seen only by them; to show one: set_sharing with its edition_id and shared: true.',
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
    title?: string | undefined;
    files: { upload_id: string }[];
    share: boolean;
    code?: string | undefined;
  },
): Promise<boolean> {
  if (!a.share) return false;
  const [book] = await summariesByIds(env.ctx, [a.book_id]);
  mustBeShared(book);
  if (!book) return false;
  const uploads = a.files.map((f) => f.upload_id);
  const name =
    a.title ?? (uploads.length === 1 ? (await getUpload(env.ctx, uploads[0]!)).name : '');
  const what = [
    name ? quoted(name) : 'A new edition',
    uploads.length > 1 ? `(${count(uploads.length, 'file')})` : '',
  ].filter(Boolean);
  mustAgree(env, 'add_book', a.code, {
    about: [book.id, uploads],
    words: [
      `You share ${byline(book)}. ${what.join(' ')} is added to it for everyone on this server to see too: they can read, listen to and download it, with what is added to it later.`,
      `You can hide or remove it again. ${STAYS_WITH_THEM}`,
    ],
  });
  return true;
}

const isOneEbook = async (env: ToolEnv, uploads: string[]) =>
  uploads.length === 1 && /\.(epub|pdf)$/i.test((await getUpload(env.ctx, uploads[0]!)).name);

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
