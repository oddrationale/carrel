/**
 * What a change does, worked out before it happens: what is lost, who else notices, and whether it can be undone.
 * The server gives these facts (POST /preview); the words are made from them alone, here, the same for every app and
 * agent. A mark goes with them. It stands for exactly these facts, and an agent's change only goes through with it.
 */
import { z } from 'zod';
import { derivedKindLabel, fileSize } from './format.js';

/** The request header with the mark of what the person agreed to. */
export const AGREED_HEADER = 'Carrel-Agreed';

const Named = z.object({ id: z.string(), title: z.string() });

export const DeleteEditionEffects = z.object({
  operation: z.literal('deleteEdition'),
  /** With its authors, since two books can have the same title */
  book: Named.extend({ authors: z.array(z.string()) }),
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

/** One of these for each operation that can be looked at first. More are added. */
export const Effects = z.discriminatedUnion('operation', [DeleteEditionEffects]);

/** The operation, by its `operationId`, and what it takes: what is in its path and its body, together. */
export const PreviewRequest = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('deleteEdition'),
    input: z.object({ id: z.string().uuid().toLowerCase() }),
  }),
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
}

/** (Names are as people wrote them. Clean them first where they could be taken for the server's own words.) */
export function effectWords(e: Effects): EffectWords {
  const { edition, lost } = e;
  const by = e.book.authors.join(', ') || 'Unknown author';
  const name = `“${edition.title}” (${edition.label}, ${fileSize(edition.sizeBytes)})`;
  const goes = [
    lost.place && `your ${edition.kind === 'audiobook' ? 'listening' : 'reading'} place in it`,
    lost.readAlongWith.length > 0 &&
      `its read-along with ${lost.readAlongWith.map((x) => `“${x.title}”`).join(', ')}`,
    lost.transcript && 'its transcript',
    lost.notes.length > 0 &&
      `what you have about its chapters, all versions of it: ${lost.notes.map((n) => `“${n.title}” (${derivedKindLabel(n.kind)})`).join(', ')}`,
  ].filter(Boolean);
  const who = e.seenBy === 'sharer' ? `“${e.sharer}”` : 'Everyone else on this server';
  return {
    title: 'Remove this edition?',
    paragraphs: [
      `${name} is deleted from “${e.book.title} by ${by}”${goes.length ? `, with ${goes.join('; ')}` : ''}.`,
      e.seenBy !== 'you' &&
        `${who} sees it now, and loses it with their place in it. If someone synced it with a file of their own, that read-along is deleted too. ${STAYS_WITH_THEM}`,
      'This can’t be undone.',
      edition.imported &&
        'The original in your sources isn’t touched, and Carrel won’t import it again.',
    ].filter((p) => p !== false),
    done: `Removed the edition ${name}`,
  };
}
