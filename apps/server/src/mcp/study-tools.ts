/**
 * Studying and reading: quizzing the user on their cards, taking cards and notes away, and moving the place in a
 * book. Making cards and notes is in write-tools.ts.
 */
import { z } from 'zod';
import { isReadableDerived, type Edition, type ReviewItem } from '@carrel/shared';
import { seeEdition } from '../services/access.js';
import { audiobookChapters, getEdition, summariesByIds } from '../services/books.js';
import type { Check } from '../services/context.js';
import { deleteDerived, deleteDerivedVersion, getDerived } from '../services/derived.js';
import { getProgress, putProgress } from '../services/progress.js';
import {
  cardsByIds,
  cardsChanged,
  deleteCards,
  reviewCard,
  reviewNext,
  studySummary,
  undoLastReview,
} from '../services/study.js';
import { textChapters, textPlace, type Place } from '../services/text.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { chapterAt } from '../lib/progress.js';
import { agreedCode, byline, mustAgree } from './agree.js';
import { ADDS, noteChange, readTool, REPLACES, writeTool, type ToolEnv } from './env.js';
import { clock, count, kindLabel, plain, quoted } from './format.js';
import { bookId, uuid } from './read-tools.js';

const cardId = uuid.describe('A card_id from review_next or get_deck');
const onlyBook = bookId.optional().describe('Only the cards of this book; leave it out for all');

/** A card to ask the user, for the agent's eyes. */
function toAsk(item: ReviewItem | null, remaining: number): string {
  if (!item) return 'Nothing more is due now.';
  const { card, intervals: i } = item;
  return [
    `${count(remaining, 'card')} left. Ask this, and keep the answer back until the user has tried:`,
    `Q: ${card.question}`,
    `A: ${card.answer}`,
    [
      item.bookTitle &&
        `from ${quoted(item.bookTitle)}${card.source ? `, ${plain(card.source.label)}` : ''}`,
      `card_id: ${card.id}`,
    ]
      .filter(Boolean)
      .join(' · '),
    `Comes back in: again ${i.again}, hard ${i.hard}, good ${i.good}, easy ${i.easy}`,
  ].join('\n');
}

export function registerStudyTools(env: ToolEnv) {
  const { ctx } = env;

  // ---------------------------------------------------------------- reviews
  readTool(
    env,
    'review_next',
    {
      title: 'Get the next flashcard to review',
      description:
        'The next flashcard that is due, to quiz the user on. Ask the question alone, wait for their answer, then show the card’s answer. ' +
        'They say how it went (again, hard, good or easy), or agree with what you suggest: record that with grade_card, which answers with the next card.',
      input: z.object({ book_id: onlyBook }),
    },
    async (a) => {
      const { item, remaining, done } = await reviewNext(ctx, a.book_id);
      const today = done.total ? `Reviewed today: ${count(done.total, 'card')}.` : '';
      if (item) return [toAsk(item, remaining), today].filter(Boolean).join('\n');
      const { soon } = a.book_id ? {} : await studySummary(ctx);
      return [
        'Nothing is due now.',
        soon &&
          `Next: ${count(soon.count, 'card')} from ${quoted(soon.bookTitle)} in ${soon.inLabel}.`,
        today,
      ]
        .filter(Boolean)
        .join(' ');
    },
  );

  writeTool(
    env,
    'grade_card',
    {
      title: 'Record how a review went',
      description:
        'Record how well the user knew a flashcard, which decides when it comes back. Only after they answered it, and with the grade they gave or agreed to: ' +
        'again (they didn’t know it), hard, good or easy. Call it once for each answer. To undo it, use undo_last_review. Answers with the next card.',
      input: z.object({
        card_id: cardId,
        rating: z.enum(['again', 'hard', 'good', 'easy']),
        book_id: onlyBook,
      }),
      // Adds a review; the ones before and the schedule from before it are kept, and undo_last_review puts it back.
      annotations: { ...ADDS, idempotentHint: false },
    },
    async (a) => {
      const [card] = await cardsByIds(ctx, [a.card_id]);
      if (!card) throw notFound('Card not found.');
      const { next, remaining } = await reviewCard(ctx, card.id, a.rating, 0, a.book_id);
      cardsChanged(ctx, card);
      // One line for a whole session: the apps show the last 50, and what was deleted should stay among them.
      await noteChange(env, 'grade_card', 'Reviewed 1 card', card.bookId, undefined, (before) => {
        const n = /^Reviewed (\d+) cards?$/.exec(before)?.[1];
        return n && `Reviewed ${count(Number(n) + 1, 'card')}`;
      });
      return `Recorded: ${a.rating}.\n\n${toAsk(next, remaining)}`;
    },
  );

  writeTool(
    env,
    'undo_last_review',
    {
      title: 'Undo the last review',
      description:
        'Take back the last review, such as a wrong grade: the card is due again as it was before. ' +
        'Only when card_id is the card that was reviewed last, also in the app; otherwise nothing changes. To put it back, use grade_card.',
      input: z.object({ card_id: cardId }),
      annotations: { ...REPLACES, idempotentHint: false },
    },
    async (a) => {
      const c = await undoLastReview(ctx, a.card_id);
      cardsChanged(ctx, c);
      await noteChange(
        env,
        'undo_last_review',
        `Took back the last review of ${quoted(c.question)}`,
        c.bookId,
      );
      return `Took back the last review.\nQ: ${c.question}\nA: ${c.answer}\ncard_id: ${c.id}`;
    },
  );

  // ---------------------------------------------------------------- taking away
  writeTool(
    env,
    'delete_cards',
    {
      title: 'Delete flashcards',
      description:
        'Delete flashcards and how their reviews went. This can’t be undone: a card made again starts as a new one. ' +
        'First tell the user which cards, how many, and that it can’t be undone, and wait for their yes. ' +
        'To only stop a card from coming up, suspend it with update_card instead.',
      input: z.object({
        card_ids: z.array(uuid.describe('A card_id from get_deck')).min(1).max(100),
        code: agreedCode,
      }),
      // (Again, it says there are no such cards.)
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async (a) => {
      const ids = [...new Set(a.card_ids)];
      const cards = await cardsByIds(ctx, ids);
      if (cards.length < ids.length)
        throw notFound(
          ids.length === 1
            ? 'Card not found.'
            : 'Not all of these cards are there, so nothing was changed. See get_deck.',
        );
      const one = cards.length === 1;
      let gone = cards;
      await deleteCards(ctx, ids, async (now) => {
        gone = await cardsByIds(now, ids);
        mustAgree(env, 'delete_cards', a.code, {
          about: gone.map((c) => [c.id, c.question, c.answer, c.lastReview]),
          words: [
            `${one ? 'This flashcard is' : `These ${gone.length} flashcards are`} deleted, with how ${one ? 'its' : 'their'} reviews went. This can’t be undone.`,
            ...gone.map((c) => quoted(c.question)),
          ],
        });
      });
      const books = [...new Set(gone.map((c) => c.bookId))];
      for (const b of books) cardsChanged(ctx, { bookId: b });
      await noteChange(
        env,
        'delete_cards',
        `Deleted ${count(cards.length, 'card')}`,
        books.length === 1 ? books[0] : undefined,
        // What it takes to make them again.
        gone.map((c) => `Q: ${plain(c.question, 500)} A: ${plain(c.answer, 480)}`),
      );
      return `Deleted ${count(cards.length, 'card')}. What was on ${one ? 'it' : 'them'} is in Recent changes, in Settings, Connections.`;
    },
  );

  writeTool(
    env,
    'delete_notes',
    {
      title: 'Delete a summary or notes',
      description:
        'Delete a summary, notes or a study guide saved with a book, or one version of it. Its text is gone for good. ' +
        'First tell the user the title, whether it’s everything or which version, and that it can’t be undone, and wait for their yes. ' +
        'To correct notes, use update_notes: it keeps the version before.',
      input: z.object({
        item_id: uuid.describe('An item_id from get_book'),
        version: z
          .union([z.literal('all'), z.number().int().min(1)])
          .describe('all: the whole item. A number: only that version; the others stay'),
        code: agreedCode,
      }),
      // (Again, it says there is no such item or version.)
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async (a) => {
      const version = a.version === 'all' ? undefined : a.version;
      const first = await getDerived(ctx, a.item_id, version);
      if (!isReadableDerived(first))
        throw badRequest('This isn’t a summary or notes, so it can’t be deleted here.');
      if (version !== undefined && first.history.length < 2)
        throw conflict('This is the only version. Use version: all to delete the item.');
      let name = '';
      const check: Check = async (now) => {
        const d = await getDerived(now, a.item_id, version);
        const [book] = await summariesByIds(now, [d.bookId]);
        name = `${kindLabel(d.kind)} ${quoted(d.title)} of ${byline(book!)}`;
        const rest = Math.max(...d.history.map((h) => h.version).filter((v) => v !== version));
        mustAgree(env, 'delete_notes', a.code, {
          // (When they were made too: the number of a deleted version may be used again.)
          about: [d.id, a.version, d.title, d.history.map((h) => [h.version, h.createdAt])],
          words: [
            version === undefined
              ? `${name} is deleted${d.history.length > 1 ? `, with all ${d.history.length} versions` : ''}.`
              : `Version ${version} of ${name} is deleted.`,
            'Its text is gone for good: Recent changes doesn’t keep it, and the app can’t bring it back. This can’t be undone.',
            version !== undefined &&
              (rest < version
                ? `The app then opens version ${rest}.`
                : `The app still opens version ${rest}.`),
          ],
        });
      };
      if (version === undefined) await deleteDerived(ctx, first.id, check);
      else await deleteDerivedVersion(ctx, first.id, version, check);
      const did =
        version === undefined ? `Deleted ${name}` : `Deleted version ${version} of ${name}`;
      await noteChange(env, 'delete_notes', did, first.bookId);
      return `${did}.`;
    },
  );

  // ---------------------------------------------------------------- places
  writeTool(
    env,
    'set_place',
    {
      title: 'Move the reading or listening place',
      description:
        'Move the user’s place in one edition, when they say where they are, such as after reading on paper. Give one of chapter, time or percent. ' +
        'A chapter’s start and a time are exact; a paragraph or percent of an ebook lands near there. The answer says where the place was and how to put it back. ' +
        'Only the user’s own place moves. What counts as a spoiler goes by it: notes about the chapters before it show. A device that has the book open can save its own place again.',
      input: z.object({
        edition_id: uuid.describe('An edition_id from get_book'),
        chapter: z.number().int().min(1).optional().describe('Its number in get_contents'),
        paragraph: z.number().int().min(1).optional().describe('In that chapter, from read_text'),
        time: z
          .string()
          .regex(/^\d+(:[0-5]?\d){1,2}$/)
          .optional()
          .describe('Of an audiobook: 1:02:10 or 62:10'),
        percent: z.number().min(0).max(100).optional().describe('100 when they finished it'),
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      if ([a.chapter, a.time, a.percent].filter((x) => x !== undefined).length !== 1)
        throw badRequest('Give one of chapter, time or percent.');
      if (a.paragraph && !a.chapter) throw badRequest('A paragraph needs its chapter.');
      const { book_id } = await seeEdition(ctx, a.edition_id);
      const e = await getEdition(ctx, a.edition_id);
      const to = await placeIn(env, book_id, e, a);
      const before = await getProgress(ctx, e.id);
      const at = new Date().toISOString();
      const saved = await putProgress(ctx, e.id, { ...to, clientUpdatedAt: at, device: env.agent });
      if (saved.updatedAt !== at)
        throw conflict('A device saved a newer place just now, so nothing was changed.');
      const audio = e.kind === 'audiobook';
      const timeOf = (p: Pick<Place, 'locator' | 'fraction'>) =>
        clock(p.locator.audioMs ?? p.fraction * (e.durationMs ?? 0));
      const tenths = (p: Pick<Place, 'fraction'>) => Math.round(p.fraction * 1000) / 10;
      // (Exact enough to go back there by hand: a whole percent of an audiobook can be many minutes.)
      const spot = (p: { label?: string | undefined } & Pick<Place, 'locator' | 'fraction'>) =>
        [plain(p.label ?? ''), audio && timeOf(p), `${tenths(p)}%`].filter(Boolean).join(', ');
      const was = before ? `it was at ${spot(before)}` : 'it had no place yet';
      await noteChange(
        env,
        'set_place',
        `Moved your place in ${quoted(e.title)} to ${spot(to)}; ${was}`,
        book_id,
      );
      const back = before && (audio ? `time: ${timeOf(before)}` : `percent: ${tenths(before)}`);
      return [
        `${quoted(e.title)} opens at ${spot(to)} now; ${was}.`,
        back && `To put it back${audio ? '' : ' near there'}: set_place with ${back}`,
      ]
        .filter(Boolean)
        .join('\n');
    },
  );
}

/** Where in the edition that is, as the apps save it. */
async function placeIn(
  { ctx }: ToolEnv,
  book: string,
  e: Edition,
  a: {
    chapter?: number | undefined;
    paragraph?: number | undefined;
    time?: string | undefined;
    percent?: number | undefined;
  },
): Promise<Place> {
  const audio = await audiobookChapters(ctx, book, e.id);
  if (audio) {
    const length = audio.durationMs;
    if (!length) throw badRequest('This audiobook has no length yet, so its place can’t be moved.');
    let ms = ((a.percent ?? 0) / 100) * length;
    if (a.time) ms = a.time.split(':').reduce((n, s) => n * 60 + Number(s), 0) * 1000;
    else if (a.chapter && audio.hasText)
      ms = (await textPlace(ctx, e.id, a.chapter, a.paragraph)).locator.audioMs ?? 0;
    else if (a.chapter) {
      const c = audio.chapters[a.chapter - 1];
      if (!c || a.paragraph)
        throw badRequest(
          c
            ? 'This audiobook has no transcript, so it has no paragraphs. Give the chapter or a time.'
            : `This audiobook has ${count(audio.chapters.length, 'chapter')}.`,
        );
      ms = c.startMs;
    }
    if (ms > length) throw badRequest(`This audiobook is ${clock(length)} long.`);
    ms = Math.round(ms);
    return {
      locator: { editionId: e.id, audioMs: ms },
      fraction: ms / length,
      label: chapterAt(audio.chapters, ms)?.title ?? '',
    };
  }
  if (a.time) throw badRequest('A time only works in an audiobook. Give the chapter or percent.');
  if (a.chapter) return textPlace(ctx, e.id, a.chapter, a.paragraph);
  const fraction = a.percent! / 100;
  const inIt = (await textChapters(ctx, e.id)).findLast((c) => c.start <= fraction);
  return { locator: { editionId: e.id, fraction }, fraction, label: inIt?.label ?? '' };
}
