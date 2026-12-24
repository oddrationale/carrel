/**
 * What a change does, worked out before it happens: what is lost, who else notices, and whether it can be undone.
 * The server gives these facts (POST /preview); the words are made from them alone, here, the same for every app and
 * agent. A mark goes with them. It stands for exactly these facts, and an agent's change only goes through with it.
 */
import { z } from 'zod';
import { derivedKindLabel, fileSize } from './format.js';
import { othersKeep } from './sharing.js';

/** The request header with the mark of what the person agreed to. */
export const AGREED_HEADER = 'Carrel-Agreed';

const Named = z.object({ id: z.string(), title: z.string() });
/** With its authors, since two books can have the same title */
const NamedBook = Named.extend({ authors: z.array(z.string()) });
/** Who sees a book when it's in the library: only this person, or everyone here */
const bookSeenBy = z.enum(['you', 'everyone']);

export const DeleteEditionEffects = z.object({
  operation: z.literal('deleteEdition'),
  book: NamedBook,
  edition: Named.extend({
    kind: z.enum(['ebook', 'audiobook']),
    /** What tells it apart from the book's other editions: "EPUB", "Read by Jim Dale" */
    label: z.string(),
    sizeBytes: z.number(),
    /** It came from a source folder. The original stays there and isn't imported again. */
    imported: z.boolean(),
  }),
  /** Who has it now, and loses it: only this person, everyone here, or besides them only whoever shares the book. */
  seenBy: z.enum(['you', 'everyone', 'sharer']),
  /** With `sharer`: their name */
  sharer: z.string().optional(),
  /** What goes with it. Only what this person sees: that others may have more is said in general. */
  lost: z.object({
    place: z.boolean(),
    transcript: z.boolean(),
    readAlongWith: z.array(Named),
    notes: z.array(Named.extend({ kind: z.string() })),
  }),
  undo: z.object({ how: z.literal('none') }),
});

export const TrashBookEffects = z.object({
  operation: z.literal('trashBook'),
  book: NamedBook,
  /** With `everyone`, nobody else sees it any more */
  seenBy: bookSeenBy,
  /** It's there already: nothing changes */
  already: z.boolean(),
  undo: z.object({
    how: z.literal('restore'),
    /** For how long it can be put back once it's moved; 0: until the person empties the trash. Not when it's there. */
    days: z.number().optional(),
    /** When it's there already: from when on it's deleted for good. Not when that never happens by itself. */
    deleteAfter: z.string().datetime().optional(),
  }),
});

export const RestoreBookEffects = z.object({
  operation: z.literal('restoreBook'),
  book: NamedBook,
  /** With `everyone`, they see it again */
  seenBy: bookSeenBy,
  /** What is in it that others don't see then either */
  hidden: z.array(Named),
  undo: z.object({ how: z.literal('trash') }),
});

export const DeleteTrashedBookEffects = z.object({
  operation: z.literal('deleteTrashedBook'),
  book: NamedBook,
  /** With `everyone`, they saw it before it went to the trash */
  seenBy: bookSeenBy,
  undo: z.object({ how: z.literal('none') }),
});

export const DeleteReplacedAudioEffects = z.object({
  operation: z.literal('deleteReplacedAudio'),
  book: NamedBook,
  edition: Named,
  /** What goes. None: nothing changes. */
  files: z.array(z.object({ id: z.string(), name: z.string(), sizeBytes: z.number() })),
  undo: z.object({ how: z.literal('none') }),
});

/** One of these for each operation that can be looked at first. More are added. */
export const Effects = z.discriminatedUnion('operation', [
  DeleteEditionEffects,
  TrashBookEffects,
  RestoreBookEffects,
  DeleteTrashedBookEffects,
  DeleteReplacedAudioEffects,
]);

const input = z.object({ id: z.string().uuid().toLowerCase() });

/** The operation, by its `operationId`, and what it takes: what is in its path and its body, together. */
export const PreviewRequest = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('deleteEdition'), input }),
  z.object({ operation: z.literal('trashBook'), input }),
  z.object({ operation: z.literal('restoreBook'), input }),
  z.object({ operation: z.literal('deleteTrashedBook'), input }),
  z.object({ operation: z.literal('deleteReplacedAudio'), input }),
]);

export const PreviewResponse = z.object({
  /** Whether the person has to say yes first when an agent does it */
  ask: z.boolean(),
  /** Send this back in `Carrel-Agreed` once they did. It no longer fits when any of this is different by then. */
  mark: z.string(),
  effects: Effects,
});

/** 409 `not_agreed` (no mark) or `changed` (it doesn't fit), with how things are now. Other conflicts have no `preview`. */
export const NotAgreedBody = z.object({
  error: z.object({ code: z.string(), message: z.string(), preview: PreviewResponse.optional() }),
});

export type Effects = z.infer<typeof Effects>;
export type DeleteEditionEffects = z.infer<typeof DeleteEditionEffects>;
export type TrashBookEffects = z.infer<typeof TrashBookEffects>;
export type RestoreBookEffects = z.infer<typeof RestoreBookEffects>;
export type DeleteTrashedBookEffects = z.infer<typeof DeleteTrashedBookEffects>;
export type DeleteReplacedAudioEffects = z.infer<typeof DeleteReplacedAudioEffects>;
export type PreviewRequest = z.infer<typeof PreviewRequest>;
export type PreviewResponse = z.infer<typeof PreviewResponse>;
export type NotAgreedBody = z.infer<typeof NotAgreedBody>;

export const STAYS_WITH_THEM = 'What people downloaded by then stays with them.';

export interface EffectWords {
  title: string;
  /** What to tell the person before, a paragraph each. "You" is them. */
  paragraphs: string[];
  /** What was done, in a line without a full stop */
  done: string;
  /** The books when `done` only counts them */
  which: string[];
}

type Book = z.infer<typeof NamedBook>;
/** “Emma by Jane Austen” */
export const bookName = (b: Book) => `“${b.title} by ${b.authors.join(', ') || 'Unknown author'}”`;
const quoted = (some: { title: string }[]) => some.map((x) => `“${x.title}”`).join(', ');

/** What can be asked about for several books together */
export type OfBooks = TrashBookEffects | RestoreBookEffects | DeleteTrashedBookEffects;
type OfOne = DeleteEditionEffects | DeleteReplacedAudioEffects;

/**
 * For one change, or for the same one to several books that are asked about together (at least one).
 * (Names are as people wrote them. Clean them first where they could be taken for the server's own words.)
 */
export function effectWords(e: OfOne | OfBooks | OfBooks[]): EffectWords {
  const words = Array.isArray(e) ? booksWords(e) : wordsOf(e);
  const paragraphs = words.paragraphs.filter((p) => typeof p === 'string');
  const which = Array.isArray(e) ? e.filter((x) => !isThere(x)).map((x) => bookName(x.book)) : [];
  return { ...words, paragraphs, which: which.length > 1 ? which : [] };
}

type Draft = Omit<EffectWords, 'paragraphs' | 'which'> & { paragraphs: (string | false)[] };

function wordsOf(e: Effects): Draft {
  if (e.operation === 'deleteEdition') return editionWords(e);
  if (e.operation === 'deleteReplacedAudio') return replacedWords(e);
  return booksWords([e]);
}

function editionWords(e: DeleteEditionEffects): Draft {
  const { edition, lost } = e;
  const name = `“${edition.title}” (${edition.label}, ${fileSize(edition.sizeBytes)})`;
  const goes = [
    lost.place && `your ${edition.kind === 'audiobook' ? 'listening' : 'reading'} place in it`,
    lost.readAlongWith.length > 0 && `its read-along with ${quoted(lost.readAlongWith)}`,
    lost.transcript && 'its transcript',
    lost.notes.length > 0 &&
      `what you have about its chapters, all versions of it: ${lost.notes.map((n) => `“${n.title}” (${derivedKindLabel(n.kind)})`).join(', ')}`,
  ].filter(Boolean);
  const who = e.seenBy === 'sharer' ? `“${e.sharer}”` : 'Everyone else on this server';
  return {
    title: 'Remove this edition?',
    paragraphs: [
      `${name} is deleted from ${bookName(e.book)}${goes.length ? `, with ${goes.join('; ')}` : ''}.`,
      e.seenBy !== 'you' &&
        `${who} sees it now, and loses it with their place in it. If someone synced it with a file of their own, that read-along is deleted too. ${STAYS_WITH_THEM}`,
      'This can’t be undone.',
      edition.imported &&
        'The original in your sources isn’t touched, and Carrel won’t import it again.',
    ],
    done: `Removed the edition ${name}`,
  };
}

function replacedWords({ book, edition, files }: DeleteReplacedAudioEffects): Draft {
  const one = files.length === 1;
  const size = fileSize(files.reduce((n, f) => n + f.sizeBytes, 0));
  const what = `${files.length} older audio ${one ? 'file' : 'files'} of “${edition.title}” in ${bookName(book)} (${size})`;
  return {
    title: 'Remove the older audio?',
    paragraphs: files.length
      ? [
          `${what} ${one ? 'is' : 'are'} deleted:`,
          ...files.map((f) => `“${f.name}”`),
          'What plays now stays. This can’t be undone.',
        ]
      : [`“${edition.title}” has no older audio.`],
    done: files.length ? `Removed ${what}` : `“${edition.title}” has no older audio`,
  };
}

/** In the trash already, so nothing happens to it */
const isThere = (e: OfBooks): e is TrashBookEffects => e.operation === 'trashBook' && e.already;
const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });

/** About moving books to the trash that are there already. When they go stays as it was. */
function thereWords(there: TrashBookEffects[]): Draft {
  const what = there.length === 1 ? bookName(there[0]!.book) : `${there.length} books`;
  const already = `${what} ${there.length === 1 ? 'is' : 'are'} in the trash already`;
  return {
    title: there.length === 1 ? 'It’s in the trash already' : 'They’re in the trash already',
    paragraphs: there.map(
      ({ book, undo }) =>
        `${bookName(book)} is in the trash already. You can put it back${undo.deleteAfter ? ` until it’s deleted for good, which is after ${day(undo.deleteAfter)}` : ''}.`,
    ),
    done: already,
  };
}

function booksWords(books: OfBooks[]): Draft {
  const there = books.filter(isThere);
  if (there.length === books.length) return thereWords(there);
  const all: OfBooks[] = books.filter((e): boolean => !isThere(e));
  const one = all.length === 1;
  const shared = all.filter((e) => e.seenBy === 'everyone');
  const named = (some: OfBooks[]) =>
    some.length === 1 ? bookName(some[0]!.book) : `${some.length} books`;
  /** With a name in the sentence there is no list after it. */
  const list = (some: OfBooks[], more = '') =>
    some.length > 1
      ? some.map((e) => bookName(e.book) + (more && e.seenBy === 'everyone' ? ` · ${more}` : ''))
      : [];
  const [it, its] = one ? ['it', 'its'] : ['them', 'their'];
  const them = shared.length === 1 ? 'it' : 'them';
  const share = one ? 'it' : `${shared.length} of them`;

  const first = all[0]!;
  if (first.operation === 'trashBook') {
    const { days = 0 } = first.undo;
    return {
      title: `Move ${named(all)} to the trash?`,
      paragraphs: [
        `${named(all)} ${one ? 'leaves your library.' : 'leave your library:'}`,
        ...list(all, 'you share it'),
        `${one ? 'It waits' : 'They wait'} in the trash with ${its} places, flashcards and shelves, so you can put ${it} back${days > 0 ? ` for ${days} days. Then ${one ? 'it’s' : 'they’re'} deleted for good` : ''}.`,
        shared.length > 0 &&
          `You share ${share}. Nobody else here sees ${shared.length === 1 ? 'it' : 'those'} in the trash. Once deleted for good: ${othersKeep(shared.length).replace(/^W/, 'w')}`,
        ...thereWords(there).paragraphs,
      ],
      done: `Moved ${named(all)} to the trash`,
    };
  }
  if (first.operation === 'restoreBook') {
    const own = all.filter((e) => e.seenBy === 'you');
    return {
      title: `Put ${named(all)} back?`,
      paragraphs: [
        ...(shared.length
          ? [
              `You share ${named(shared)}${shared.length > 1 ? ':' : '.'}`,
              ...list(shared),
              `Back in your library, everyone on this server sees ${them} again and can read, listen to and download ${them}.`,
              ...shared.flatMap((e) =>
                e.operation === 'restoreBook' && e.hidden.length
                  ? [
                      `${quoted(e.hidden)} in ${bookName(e.book)} ${e.hidden.length === 1 ? 'stays' : 'stay'} hidden from others until you show ${e.hidden.length === 1 ? 'it' : 'them'}.`,
                    ]
                  : [],
              ),
            ]
          : []),
        own.length > 0 && `Only you see ${named(own)}${own.length > 1 ? ':' : '.'}`,
        ...list(own),
      ],
      done: `Put ${named(all)} back from the trash`,
    };
  }
  return {
    title: `Delete ${named(all)} for good?`,
    paragraphs: [
      `${named(all)} and ${its} places, notes and flashcards are deleted, with Carrel’s ${one ? 'copy' : 'copies'} in the library folder. This can’t be undone.`,
      ...list(all, 'you shared it'),
      shared.length > 0 && `You shared ${share}. ${othersKeep(shared.length)}`,
      'The original files in your sources aren’t touched.',
    ],
    done: `Deleted ${named(all)} for good`,
  };
}
