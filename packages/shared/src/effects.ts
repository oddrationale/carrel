/**
 * What a change does, worked out before it happens: what is lost, who else notices, and whether it can be undone.
 * The server gives these facts (POST /preview); the words are made from them alone, here, the same for every app and
 * agent. A mark goes with them. It stands for exactly these facts, and an agent's change only goes through with it.
 */
import { z } from 'zod';
import { derivedKindLabel, fileSize } from './format.js';
import {
  HideEditionRequest,
  PatchDerivedRequest,
  ShareBooksRequest,
  ShareEditionRequest,
} from './schemas.js';
import { NOTHING_TO_SHARE, OTHERS_KEEP, SHARED_IN_TRASH, sharingWords } from './sharing.js';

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
    notes: z.array(
      Named.extend({
        kind: z.string(),
        /** Addition (level 24): this person shares it, and someone else reads it now */
        shared: z.boolean().optional(),
      }),
    ),
    /** Addition (level 37), only when there are any: how many highlights of theirs */
    highlights: z.number().optional(),
    /** Addition (level 39), only when there are any: how many bookmarks of theirs */
    bookmarks: z.number().optional(),
  }),
  /** Addition (level 38), only when there are any: how many highlights of theirs move, and to which ebook */
  highlightsMove: z
    .object({ count: z.number(), to: Named.extend({ label: z.string() }) })
    .optional(),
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

/** Summaries or notes of this person's that others see when a book is shared */
export const SeenItem = Named.extend({
  kind: z.string(),
  /** It was made from a file that others don't see there */
  fromUnseen: z.boolean().optional(),
});

/** A file of a book that is being shared, as everyone here will see it */
export const SeenFile = Named.extend({
  /** "EPUB", "Read by Jim Dale" */
  label: z.string(),
  kind: z.enum(['ebook', 'audiobook']),
  /** The apps can open it. Otherwise it can only be downloaded. */
  opens: z.boolean(),
  /** Addition (level 23), only when there is one: others get its transcript with it */
  transcript: z.boolean().optional(),
  /** Addition (level 23), the same: its read-along with another of these files */
  readAlong: z.boolean().optional(),
});

/** The edition of a question about one file, with what others get along with it */
const EditionWith = Named.extend({
  /** Addition (level 23), only when it's so: others get a transcript with it that they don't have now */
  transcript: z.boolean().optional(),
  /** Addition (level 23), the same for read-along */
  readAlong: z.boolean().optional(),
});

export const SetBookSharingEffects = z.object({
  operation: z.literal('setBookSharing'),
  /** true: everyone here sees them then; false: only this person */
  shared: z.boolean(),
  books: z.array(
    NamedBook.extend({
      /** It's like that already: nothing changes */
      already: z.boolean(),
      /** When it's shared: what is in it that others don't see then either */
      hidden: z.array(Named),
      /** When it stops: files of this person whose read-along with a file that someone added is deleted */
      readAlongs: z.array(Named),
      /** Addition (level 23), when it's shared: the files others see then */
      files: z.array(SeenFile).optional(),
      /**
       * Addition (level 23), with `files`: stands for everything about the book that this person sees, and says
       * nothing by itself. It's another one when anything changed, also inside a file.
       */
      fingerprint: z.string().optional(),
      /** Addition (level 24), when it's shared: what this person shared of their own on it before */
      items: z.array(SeenItem).optional(),
      /** Addition (level 23), when it's shared: why it can't be. Others would find nothing to open in it. */
      cannot: z.enum(['no_files', 'all_hidden', 'cannot_open']).optional(),
    }),
  ),
  /** What others added doesn't come back by it */
  undo: z.object({ how: z.literal('opposite') }),
});

/** A file this person added to someone else's book */
export const SetEditionSharingEffects = z.object({
  operation: z.literal('setEditionSharing'),
  book: NamedBook,
  edition: EditionWith,
  /** true: everyone who sees the book sees it then; false: only this person */
  shared: z.boolean(),
  already: z.boolean(),
  /** Who has hidden it, by name: whose book it is. Then only they see it besides this person. */
  hiddenBy: z.string().optional(),
  undo: z.object({ how: z.literal('opposite') }),
});

/** A file in this person's own book */
export const SetEditionHiddenEffects = z.object({
  operation: z.literal('setEditionHidden'),
  book: NamedBook,
  edition: EditionWith,
  hidden: z.boolean(),
  already: z.boolean(),
  /** Who sees the book. With `you`, nothing changes for others until it's shared. */
  seenBy: bookSeenBy,
  /** Addition (level 22): it's this person's own file, which nobody else added */
  yours: z.boolean().optional(),
  /**
   * `none`: what is shown can't be hidden again by itself: a file of one's own on a book that isn't shared, or one that
   * others would then miss.
   */
  undo: z.object({ how: z.enum(['opposite', 'none']) }),
});

/** Summaries or notes of this person's, on a book they see */
export const SetDerivedSharingEffects = z.object({
  operation: z.literal('setDerivedSharing'),
  book: NamedBook,
  item: SeenItem,
  /** true: everyone who sees the book can read it then; false: only this person */
  shared: z.boolean(),
  already: z.boolean(),
  /** Who has hidden it, by name: whose book it is. Then only they see it besides this person. */
  hiddenBy: z.string().optional(),
  /** `none`: the book isn't shared any more, so it can't be shared again by itself */
  undo: z.object({ how: z.enum(['opposite', 'none']) }),
});

/** Someone else's summary or notes on this person's book */
export const SetDerivedHiddenEffects = z.object({
  operation: z.literal('setDerivedHidden'),
  book: NamedBook,
  item: SeenItem,
  /** Who shared it, by name */
  madeBy: z.string(),
  hidden: z.boolean(),
  already: z.boolean(),
  undo: z.object({ how: z.literal('opposite') }),
});

/** A change to summaries or notes that others can read: what they read changes with it */
const changesDerived = <T extends 'addDerivedVersion' | 'updateDerivedItem'>(operation: T) =>
  z.object({
    operation: z.literal(operation),
    book: NamedBook,
    item: SeenItem,
    /** What it will be called, when the change renames it. The yes is for just that title. */
    title: z.string().optional(),
    /** Whether anyone but this person reads it now */
    seenByOthers: z.boolean(),
    /** A new version keeps the one before; a title isn't kept */
    undo: z.object({ how: z.literal('none') }),
  });
export const AddDerivedVersionEffects = changesDerived('addDerivedVersion');
export const UpdateDerivedItemEffects = changesDerived('updateDerivedItem');

/** One of these for each operation that can be looked at first. More are added. */
export const Effects = z.discriminatedUnion('operation', [
  DeleteEditionEffects,
  TrashBookEffects,
  RestoreBookEffects,
  DeleteTrashedBookEffects,
  DeleteReplacedAudioEffects,
  SetBookSharingEffects,
  SetEditionSharingEffects,
  SetEditionHiddenEffects,
  SetDerivedSharingEffects,
  SetDerivedHiddenEffects,
  AddDerivedVersionEffects,
  UpdateDerivedItemEffects,
]);

const input = z.object({ id: z.string().uuid().toLowerCase() });

const Renaming = PatchDerivedRequest.pick({ title: true });

/** The operation, by its `operationId`, and what it takes: what is in its path and its body, together. */
export const PreviewRequest = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('deleteEdition'), input }),
  z.object({ operation: z.literal('trashBook'), input }),
  z.object({ operation: z.literal('restoreBook'), input }),
  z.object({ operation: z.literal('deleteTrashedBook'), input }),
  z.object({ operation: z.literal('deleteReplacedAudio'), input }),
  z.object({ operation: z.literal('setBookSharing'), input: ShareBooksRequest }),
  z.object({
    operation: z.literal('setEditionSharing'),
    input: input.extend(ShareEditionRequest.shape),
  }),
  z.object({
    operation: z.literal('setEditionHidden'),
    input: input.extend(HideEditionRequest.shape),
  }),
  z.object({
    operation: z.literal('setDerivedSharing'),
    input: input.extend(ShareEditionRequest.shape),
  }),
  z.object({
    operation: z.literal('setDerivedHidden'),
    input: input.extend(HideEditionRequest.shape),
  }),
  /** (Of what is saved, only a new title changes the question.) */
  z.object({ operation: z.literal('addDerivedVersion'), input: input.extend(Renaming.shape) }),
  z.object({ operation: z.literal('updateDerivedItem'), input: input.extend(Renaming.shape) }),
]);

export const PreviewResponse = z.object({
  /** Whether the person has to say yes first when an agent does it */
  ask: z.boolean(),
  /**
   * Send this back in `Carrel-Agreed` once they did. It counts for one change and at least half a day, and doesn't fit
   * any more when any of this is different by then.
   */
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
export type SetBookSharingEffects = z.infer<typeof SetBookSharingEffects>;
export type SeenFile = z.infer<typeof SeenFile>;
export type SeenItem = z.infer<typeof SeenItem>;
export type SetDerivedSharingEffects = z.infer<typeof SetDerivedSharingEffects>;
export type SetDerivedHiddenEffects = z.infer<typeof SetDerivedHiddenEffects>;
export type ChangeDerivedEffects =
  | z.infer<typeof AddDerivedVersionEffects>
  | z.infer<typeof UpdateDerivedItemEffects>;
export type SetEditionSharingEffects = z.infer<typeof SetEditionSharingEffects>;
export type SetEditionHiddenEffects = z.infer<typeof SetEditionHiddenEffects>;
export type PreviewRequest = z.infer<typeof PreviewRequest>;
export type PreviewResponse = z.infer<typeof PreviewResponse>;
export type NotAgreedBody = z.infer<typeof NotAgreedBody>;

export const STAYS_WITH_THEM = 'What people downloaded stays with them.';

export interface EffectWords {
  title: string;
  /** What to tell the person before, a paragraph each. "You" is them. */
  paragraphs: string[];
  /** What was done, in a line without a full stop */
  done: string;
  /** The books when `done` only counts them */
  which: string[];
  /** What the button that agrees says, where it isn't the change's usual name */
  yes?: string;
}

type Book = z.infer<typeof NamedBook>;
/** “Emma by Jane Austen” */
export const bookName = (b: Book) => `“${b.title} by ${b.authors.join(', ') || 'Unknown author'}”`;
const quoted = (some: { title: string }[]) => some.map((x) => `“${x.title}”`).join(', ');

/** What can be asked about for several books together */
export type OfBooks = TrashBookEffects | RestoreBookEffects | DeleteTrashedBookEffects;

/**
 * For one change, or for the same one to several books that are asked about together (at least one).
 * (Names are as people wrote them. Clean them first where they could be taken for the server's own words.)
 */
export function effectWords(e: Effects | OfBooks[]): EffectWords {
  const words = Array.isArray(e) ? booksWords(e) : wordsOf(e);
  const paragraphs = words.paragraphs.filter((p) => typeof p === 'string');
  const books = Array.isArray(e)
    ? e.filter((x) => !isThere(x)).map((x) => x.book)
    : e.operation === 'setBookSharing'
      ? toChange(e)
      : [];
  return { ...words, paragraphs, which: books.length > 1 ? books.map(bookName) : [] };
}

type Draft = Omit<EffectWords, 'paragraphs' | 'which'> & { paragraphs: (string | false)[] };

function wordsOf(e: Effects): Draft {
  if (e.operation === 'deleteEdition') return editionWords(e);
  if (e.operation === 'deleteReplacedAudio') return replacedWords(e);
  if (e.operation === 'setBookSharing') return bookSharingWords(e);
  if (e.operation === 'setEditionSharing') return editionSharingWords(e);
  if (e.operation === 'setEditionHidden') return editionHiddenWords(e);
  if (e.operation === 'setDerivedSharing') return itemSharingWords(e);
  if (e.operation === 'setDerivedHidden') return itemHiddenWords(e);
  if (e.operation === 'addDerivedVersion' || e.operation === 'updateDerivedItem')
    return itemChangeWords(e);
  return booksWords([e]);
}

function editionWords(e: DeleteEditionEffects): Draft {
  const { edition, lost, highlightsMove: move } = e;
  const name = `“${edition.title}” (${edition.label}, ${fileSize(edition.sizeBytes)})`;
  const goes = [
    lost.place && `your ${edition.kind === 'audiobook' ? 'listening' : 'reading'} place in it`,
    lost.bookmarks && `your bookmarks in it (${lost.bookmarks})`,
    lost.highlights && `your highlights in it (${lost.highlights}), with their notes`,
    lost.readAlongWith.length > 0 && `its read-along with ${quoted(lost.readAlongWith)}`,
    lost.transcript && 'its transcript',
    lost.notes.length > 0 &&
      `your study material for its chapters, in all versions: ${lost.notes.map((n) => `“${n.title}” (${derivedKindLabel(n.kind)})`).join(', ')}`,
  ].filter(Boolean);
  const who = e.seenBy === 'sharer' ? `“${e.sharer}”` : 'Everyone else';
  return {
    title: `Delete this ${edition.kind}?`,
    paragraphs: [
      `${name} is deleted from ${bookName(e.book)}${goes.length ? `, with ${goes.join('; ')}` : ''}.`,
      !!move &&
        `Your highlights in it (${move.count}), with their notes, move to “${move.to.title}” (${move.to.label}).`,
      e.seenBy !== 'you' &&
        `${who} loses it, their place in it and any read-along they made with it. ${STAYS_WITH_THEM}`,
      lost.notes.some((n) => n.shared) &&
        `Others lose ${quoted(lost.notes.filter((n) => n.shared))} too, which you share.`,
      'This can’t be undone.',
      edition.imported && 'The original stays in its watched folder. Carrel won’t import it again.',
    ],
    done: `Deleted the ${edition.kind} ${name}`,
  };
}

function replacedWords({ book, edition, files }: DeleteReplacedAudioEffects): Draft {
  const one = files.length === 1;
  const size = fileSize(files.reduce((n, f) => n + f.sizeBytes, 0));
  const what = `${files.length} older audio ${one ? 'file' : 'files'} of “${edition.title}” in ${bookName(book)} (${size})`;
  return {
    title: 'Delete the older audio?',
    paragraphs: files.length
      ? [
          `${what} ${one ? 'is' : 'are'} deleted:`,
          ...files.map((f) => `“${f.name}”`),
          'The current audio stays. This can’t be undone.',
        ]
      : [`“${edition.title}” has no older audio.`],
    done: files.length ? `Deleted ${what}` : `“${edition.title}” has no older audio`,
  };
}

const toChange = (e: SetBookSharingEffects) => e.books.filter((b) => !b.already);
/** “A”, “B” in “Emma by Jane Austen” stay hidden … */
export const staysHidden = (hidden: { title: string }[], book: Book) => {
  const one = hidden.length === 1;
  return `${quoted(hidden)} in ${bookName(book)} ${one ? 'stays' : 'stay'} hidden from others until you show ${one ? 'it' : 'them'}.`;
};

/** A file in a list of what others will see: its kind, and its title where that isn't the book's. */
export const seenFileLine = (f: SeenFile, bookTitle: string): string => {
  const name = f.title && f.title !== bookTitle ? `“${f.title}” (${f.label})` : f.label;
  const along = alongWith(f);
  return `${name}${f.opens ? '' : ', download only'}${along ? `, with ${along}` : ''}`;
};

/** "transcript and read-along", or one of them, or nothing */
const alongWith = (f: { transcript?: boolean | undefined; readAlong?: boolean | undefined }) =>
  [f.transcript && 'transcript', f.readAlong && 'read-along'].filter(Boolean).join(' and ');

const getsAlong = (e: { edition: z.infer<typeof EditionWith> }) => {
  const along = alongWith(e.edition);
  return !!along && `Its ${along} will be shared too.`;
};

/** “the study guide “Emma”” */
const itemName = (i: { kind: string; title: string }) =>
  `the ${derivedKindLabel(i.kind).toLowerCase()} “${i.title}”`;
const FROM_UNSEEN = 'made from a file that others don’t see';
/** The line for something of one's own that others read along with the book, in the list of what they will see */
export const seenItemLine = (i: SeenItem): string =>
  `Your ${derivedKindLabel(i.kind).toLowerCase()} “${i.title}”${i.fromUnseen ? `, ${FROM_UNSEEN}` : ''}`;

function itemSharingWords(e: SetDerivedSharingEffects): Draft {
  const item = `${itemName(e.item)} in ${bookName(e.book)}`;
  const done = `${e.shared ? 'Shared' : 'Stopped sharing'} ${itemName(e.item)} of ${bookName(e.book)}`;
  if (e.already) return alreadySo(done);
  if (!e.shared)
    return {
      title: 'Stop sharing this?',
      paragraphs: [
        e.undo.how === 'none'
          ? `Only you see ${item} now, because the book isn’t shared. If you share the book again, this stays private.`
          : `Only you will see ${item}. You can share it again at any time.`,
        STAYS_WITH_THEM,
      ],
      done,
    };
  return {
    ...(e.hiddenBy === undefined
      ? { title: 'Share this with everyone?' }
      : { title: `Share this with “${e.hiddenBy}”?`, yes: 'Share' }),
    paragraphs: [
      e.hiddenBy === undefined
        ? `Everyone who sees the book will be able to read ${item}.`
        : `Only “${e.hiddenBy}”, who owns the book, will be able to read ${item}. They hide it from everyone else, but can show it at any time.`,
      !!e.item.fromUnseen && `It was ${FROM_UNSEEN}, and may tell them what is in that file.`,
      'Others always see the newest version.',
      `You can stop sharing at any time. ${STAYS_WITH_THEM}`,
    ],
    done,
  };
}

function itemHiddenWords(e: SetDerivedHiddenEffects): Draft {
  const item = `${itemName(e.item)} in ${bookName(e.book)}`;
  const done = `${e.hidden ? 'Hid' : 'Showed'} “${e.madeBy}”’s ${item.replace(/^the /, '')}`;
  if (e.already) return alreadySo(done);
  return e.hidden
    ? {
        title: 'Hide this from others?',
        paragraphs: [
          `Only you and “${e.madeBy}” will see ${item}. You can show it again at any time.`,
          STAYS_WITH_THEM,
        ],
        done,
      }
    : {
        title: 'Show this to everyone?',
        paragraphs: [
          `Everyone who sees the book will be able to read ${item}.`,
          `You can hide it again at any time. ${STAYS_WITH_THEM}`,
        ],
        done,
      };
}

/** A name for a line of Recent changes, which is cut at 500 characters: a long one keeps both its ends. */
const shortened = (name: string) => {
  // (By code points: no half of an emoji is left behind.)
  const chars = Array.from(name);
  return chars.length <= 70 ? name : `${chars.slice(0, 45).join('')}…${chars.slice(-20).join('')}`;
};

function itemChangeWords(e: ChangeDerivedEffects): Draft {
  const item = `${itemName(e.item)} in ${bookName(e.book)}`;
  const version = e.operation === 'addDerivedVersion';
  const renamed = e.title === undefined ? '' : `, now called “${shortened(e.title)}”`;
  const was = itemName({ kind: e.item.kind, title: shortened(e.item.title) });
  const where = `“${shortened(bookName(e.book).slice(1, -1))}”`;
  const done = `${version ? 'Saved a new version of' : 'Changed the details of'} ${was} in ${where}${renamed}`;
  const newName = e.title === undefined ? '' : ` It will be called “${e.title}”.`;
  const forOthers = version
    ? `Others will see the new version.${newName}`
    : e.title === undefined
      ? 'Its details change for others too.'
      : `It will be called “${e.title}”, for others too.`;
  return {
    title: e.seenByOthers ? 'Change this for everyone?' : 'Change this?',
    paragraphs: [
      e.seenByOthers ? `You share ${item}. ${forOthers}` : `Only you see ${item}.${newName}`,
      version
        ? `You keep the earlier version. Others can’t see it.${e.title === undefined ? '' : ' The old title is lost.'}`
        : 'The old title is lost.',
    ],
    done,
  };
}

function bookSharingWords(e: SetBookSharingEffects): Draft {
  const books = toChange(e).filter((b) => !b.cannot);
  const stuck = toChange(e).filter((b) => b.cannot);
  const cannot = stuck.map((b) => `${bookName(b)} can’t be shared. ${NOTHING_TO_SHARE[b.cannot!]}`);
  if (!books.length && stuck.length)
    return { title: 'Nothing to share', paragraphs: cannot, done: 'Nothing was shared' };
  if (!books.length) {
    const done = e.shared ? 'Already shared' : 'Already private';
    return { title: done, paragraphs: [`${done}.`], done };
  }
  const chosen = books.filter((b) => b.items?.length);
  const words = sharingWords(
    books.map((b) => ({ title: bookName(b).slice(1, -1) })),
    e.shared,
  );
  const named = books.length === 1 ? bookName(books[0]!) : `${books.length} books`;
  return {
    title: words.title,
    paragraphs: [
      ...(books.length > 1 ? books.map(bookName) : []),
      ...words.text,
      ...books
        .filter((b) => b.files?.length)
        .map(
          (b) =>
            `Files others will see in ${bookName(b)}: ${b.files!.map((f) => seenFileLine(f, b.title)).join('; ')}.`,
        ),
      ...chosen.map(
        (b) =>
          `Others will also see what you shared before in ${bookName(b)}: ${b.items!.map((i) => `${itemName(i)}${i.fromUnseen ? `, ${FROM_UNSEEN}` : ''}`).join('; ')}.`,
      ),
      ...books.filter((b) => b.hidden.length).map((b) => staysHidden(b.hidden, b)),
      ...cannot,
      !e.shared &&
        'Read-alongs between your files and files that others added are permanently deleted. Your notes and cards about those files stay, but their links stop working.',
      ...books.flatMap((b) =>
        b.readAlongs.map((x) => `This affects “${x.title}” in ${bookName(b)}.`),
      ),
      STAYS_WITH_THEM,
    ],
    done: e.shared ? `Shared ${named} with everyone` : `Stopped sharing ${named}`,
  };
}

const USE = 'be able to read, listen to and download';

function editionSharingWords(e: SetEditionSharingEffects): Draft {
  const file = `“${e.edition.title}” in ${bookName(e.book)}`;
  const what = `“${e.edition.title}” in ${bookName(e.book)}`;
  const done = e.shared ? `Shared ${what}` : `Stopped sharing ${what}`;
  if (e.already) return alreadySo(done);
  if (!e.shared)
    return {
      title: 'Stop sharing this?',
      paragraphs: [
        `Only you will see ${file}. You can share it again at any time.`,
        STAYS_WITH_THEM,
      ],
      done,
    };
  return {
    ...(e.hiddenBy === undefined
      ? { title: 'Share this with everyone?' }
      : { title: `Share this with “${e.hiddenBy}”?`, yes: 'Share' }),
    paragraphs: [
      e.hiddenBy === undefined
        ? `Everyone who sees the book will ${USE} ${file}.`
        : `Only “${e.hiddenBy}”, who owns the book, will ${USE} ${file}. They hide it from everyone else, but can show it at any time.`,
      getsAlong(e),
      `You can stop sharing at any time. ${STAYS_WITH_THEM}`,
    ],
    done,
  };
}

function editionHiddenWords(e: SetEditionHiddenEffects): Draft {
  const file = `“${e.edition.title}” in ${bookName(e.book)}`;
  const what = `“${e.edition.title}” in ${bookName(e.book)}`;
  const seen = e.seenBy === 'everyone';
  const done = e.hidden
    ? `Hid ${what} from others`
    : seen
      ? `Showed ${what} to everyone`
      : `Stopped hiding ${what}: others see it when the book is shared`;
  if (e.already) return alreadySo(done);
  if (e.hidden)
    return {
      title: 'Hide this from others?',
      paragraphs: [
        `Only you${e.yours ? '' : ' and the person who added it'} will see ${file}. You can show it again at any time.`,
        STAYS_WITH_THEM,
      ],
      done,
    };
  return {
    title: 'Show this to everyone?',
    paragraphs: [
      seen
        ? `Everyone who sees the book will ${USE} ${file}.`
        : `Only you see ${bookName(e.book)} now. When you share it, everyone will also ${USE} “${e.edition.title}”.`,
      seen && getsAlong(e),
      `${
        seen && e.undo.how === 'none'
          ? 'You can’t hide it again while you share the book, because others need a file to open. You can stop sharing the book instead.'
          : seen || !e.yours
            ? 'You can hide it again at any time.'
            : 'You can hide it again when you share the book.'
      } ${STAYS_WITH_THEM}`,
    ],
    done,
  };
}

/** Before several files of one shared book are shown to others at once. `lines` name them (`fileLines`). */
export const showFilesWords = (
  all: SetEditionHiddenEffects[],
  lines: string[],
): Pick<EffectWords, 'title' | 'paragraphs' | 'yes'> => ({
  title: `Show ${all.length} files to everyone?`,
  paragraphs: [
    `Everyone who sees “${all[0]!.book.title}” will ${USE}:\n${lines.join('\n')}`,
    // (One of them may bring what only comes along with another one, so it isn't asked of each.)
    'Any transcripts and read-alongs of these files will be shared too.',
    `You can hide them again at any time. ${STAYS_WITH_THEM}`,
  ],
});

const alreadySo = (done: string): Draft => ({
  title: 'Nothing to change',
  paragraphs: ['This is already done.'],
  done,
});

/** In the trash already, so nothing happens to it */
const isThere = (e: OfBooks): e is TrashBookEffects => e.operation === 'trashBook' && e.already;
const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });

/** About moving books to the trash that are there already. When they go stays as it was. */
function thereWords(there: TrashBookEffects[]): Draft {
  const what = there.length === 1 ? bookName(there[0]!.book) : `${there.length} books`;
  const already = `${what} ${there.length === 1 ? 'is' : 'are'} already in the trash`;
  return {
    title: 'Already in the trash',
    paragraphs: there.map(
      ({ book, undo }) =>
        `${bookName(book)} is already in the trash. You can restore it${undo.deleteAfter ? ` until ${day(undo.deleteAfter)}. Then it is permanently deleted` : ''}.`,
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
      title: `Move ${named(all)} to trash?`,
      paragraphs: [
        `${named(all)} ${one ? 'leaves your library.' : 'leave your library:'}`,
        ...list(all, 'you share it'),
        `You can restore ${it}, with ${its} places, cards and shelves${days > 0 ? `, for ${days} days. Then ${one ? 'it is' : 'they are'} permanently deleted` : ''}.`,
        shared.length > 0 && `You share ${share}. ${SHARED_IN_TRASH}`,
        ...thereWords(there).paragraphs,
      ],
      done: `Moved ${named(all)} to trash`,
    };
  }
  if (first.operation === 'restoreBook') {
    const own = all.filter((e) => e.seenBy === 'you');
    return {
      title: `Restore ${named(all)}?`,
      paragraphs: [
        ...(shared.length
          ? [
              `Everyone on this server will see ${named(shared)} again and can read, listen to and download ${them}${shared.length > 1 ? ':' : '.'}`,
              ...list(shared),
              ...shared.flatMap((e) =>
                e.operation === 'restoreBook' && e.hidden.length
                  ? [staysHidden(e.hidden, e.book)]
                  : [],
              ),
            ]
          : []),
        own.length > 0 && `Only you will see ${named(own)}${own.length > 1 ? ':' : '.'}`,
        ...list(own),
      ],
      done: `Restored ${named(all)} from the trash`,
    };
  }
  return {
    title: `Permanently delete ${named(all)}?`,
    paragraphs: [
      `${named(all)} and ${its} files, places, notes and cards are deleted. This can’t be undone.`,
      ...list(all, 'you shared it'),
      shared.length > 0 && `You shared ${share}. ${OTHERS_KEEP}`,
      'Original files in watched folders stay.',
    ],
    done: `Permanently deleted ${named(all)}`,
  };
}
