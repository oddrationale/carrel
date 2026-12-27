import { newAnswerId } from './answers.js';
import type { ApiError } from './index.js';
import type {
  Highlight,
  HighlightColor,
  PlaceHighlightRequest,
  PutHighlightRequest,
} from '@carrel/shared';

/** The rules for highlights that the web app and the Android app share. */

export const HIGHLIGHT_COLORS: { color: HighlightColor; name: string }[] = [
  { color: 'yellow', name: 'Yellow' },
  { color: 'orange', name: 'Orange' },
  { color: 'pink', name: 'Pink' },
  { color: 'blue', name: 'Blue' },
];

/** As people see it. `version` is null until it is saved for the first time. */
export type HighlightDraft = Omit<Highlight, 'version'> & { version: number | null };

/** What the reader says of a selection. */
export interface SelectedText {
  text: string;
  highlight: Pick<Highlight, 'locator' | 'fraction' | 'label'> & { before: string; after: string };
}

export const newHighlight = (
  editionId: string,
  { text, highlight }: SelectedText,
  color: HighlightColor,
  id: string,
  now: number,
): HighlightDraft => {
  const at = new Date(now).toISOString();
  return {
    ...highlight,
    id,
    editionId,
    text,
    label: highlight.label.slice(0, 500), // the most the server takes
    color,
    note: null,
    createdAt: at,
    changedAt: at,
    version: null,
  };
};

export interface HighlightLook {
  color: HighlightColor;
  note: string | null;
}
type Body = Omit<PutHighlightRequest, 'userId'>;

/**
 * A colour or note that stays is left out: the server then keeps the one it has, which another device may have
 * changed.
 */
const writeOf = (
  h: HighlightDraft,
  { color, note }: HighlightLook,
  { at: now = Date.now(), newId = newAnswerId }: { at?: number; newId?: () => string },
): Body => {
  const { id: _, version: baseVersion, ...rest } = h;
  const isNew = baseVersion === null;
  return {
    ...rest,
    color: !isNew && color === h.color ? undefined : color,
    note: !isNew && note === (h.note ?? null) ? undefined : note,
    // Later than the change before, also when this device's clock is behind.
    changedAt: new Date(isNew ? now : Math.max(now, Date.parse(h.changedAt) + 1)).toISOString(),
    changeId: newId(),
    baseVersion,
  };
};

/** A change that was sent, until its answer is here. It can be kept as JSON. */
export interface SentHighlight {
  /** What they changed, as this device had it */
  from: HighlightDraft;
  look: HighlightLook;
  body: Body;
}

/** What the server puts between the notes of two devices */
const NOTES_LINE = '\n\n---\n\n';

/** The server says no to the change itself, so it wasn't saved. After anything else it may have been. */
const refused = (err: unknown) => [400, 404, 409, 410, 413].includes((err as ApiError)?.status);

/**
 * Save a highlight with this colour and note. When the answer to an earlier change is missing (`sent`), that one goes
 * first, exactly as it was, and the new one follows with the version that comes back. Otherwise a note that did arrive
 * would be in there twice, or the new words would be dropped.
 */
export async function saveHighlight(
  h: HighlightDraft,
  look: HighlightLook,
  io: {
    sent: SentHighlight | null;
    /** Called before a change goes out, and with null once it is answered. Give it back as `sent` the next time. */
    keep: (sent: SentHighlight | null) => void | Promise<void>;
    put: (id: string, body: Body) => Promise<Highlight>;
    /** When they made the change; default now. The later colour wins, whenever it is sent. */
    at?: number;
    /** Where the page's `crypto` isn't there, as in the Android app */
    newId?: () => string;
  },
): Promise<Highlight> {
  const send = async (change: SentHighlight) => {
    await io.keep(change);
    try {
      const saved = await io.put(h.id, change.body);
      await io.keep(null);
      return saved;
    } catch (err) {
      if (refused(err)) await io.keep(null);
      throw err;
    }
  };
  const { sent } = io;
  // (With another version this device has read the highlight again since, and that is what they changed.)
  if (sent?.from.id !== h.id || sent.from.version !== h.version)
    return send({ from: h, look, body: writeOf(h, look, io) });
  const saved = await send(sent);
  if (look.color === sent.look.color && look.note === sent.look.note) return saved;
  const ours = sent.look.note;
  // Another device changed the note too, and the server put ours after it: the new words go in the same place.
  const theirs =
    look.note && ours && saved.note?.endsWith(NOTES_LINE + ours)
      ? saved.note.slice(0, -ours.length)
      : '';
  // Theirs came after ours: then the server joins them, as it does for an old version.
  const joined = !theirs && (saved.note ?? null) !== ours;
  const base = {
    ...saved,
    // As this device sent it, so that a newer colour from elsewhere stays unless they changed theirs again
    ...sent.look,
    changedAt: sent.body.changedAt,
    version: joined ? (sent.body.baseVersion ?? 1) : saved.version,
  };
  const body = writeOf(base, look, io);
  if (body.note) body.note = theirs + body.note;
  return send({ from: h, look, body });
}

/** Those of one ebook, in the order of the book. */
export const highlightsIn = (all: Highlight[], editionId: string): Highlight[] =>
  all
    .filter((h) => h.editionId === editionId)
    .sort((a, b) => a.fraction - b.fraction || a.createdAt.localeCompare(b.createdAt));

/** For the readers, which draw the last one on top and give it the tap: that is the newest. */
export const highlightsToDraw = (list: Highlight[]) =>
  list
    // (Its place is still the one in another ebook.)
    .filter((h) => !h.moved)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(({ id, locator, color, note }) => ({
      ...locator,
      id,
      color: color ?? 'yellow',
      note: !!note,
    }));

/**
 * Where to go for one. A page of a PDF is shown from a little above it. One that came from another ebook, and hasn't
 * been found in this one, was about here.
 */
export const placeOfHighlight = ({
  locator,
  fraction,
  moved,
}: Pick<Highlight, 'locator' | 'fraction' | 'moved'>) => {
  if (moved) return { fraction };
  if ('cfi' in locator) return { cfi: locator.cfi };
  const y = Math.max(0, locator.areas[0]!.y - 0.05).toFixed(4);
  return { href: `#page=${locator.page}&y=${y}`, fraction };
};

/** In the place of where it is, for one with `moved: 'not_found'`. */
export const TEXT_NOT_FOUND = 'Can’t find this text in the book.';

type Place = PlaceHighlightRequest['place'];

/**
 * Look for the highlights that came to this ebook from one that was deleted, and tell the server where they are.
 * Answers with those as the server has them then. When it fails, the rest is for the next time the ebook is opened.
 */
export async function placeMoved(
  list: Highlight[],
  io: {
    /** The reader's search through the whole ebook */
    find: (moved: Highlight[]) => Promise<{ id: string; place: Place }[]>;
    save: (id: string, place: Place) => Promise<Highlight>;
  },
): Promise<Highlight[]> {
  const moved = list.filter((h) => h.moved === 'unchecked');
  const saved: Highlight[] = [];
  if (moved.length)
    for (const { id, place } of await io.find(moved))
      saved.push(await io.save(id, place && { ...place, label: place.label.slice(0, 500) }));
  return saved;
}
