/**
 * The built-in librarian: settings, chats and the stream of a reply. Everything here is an addition
 * to the API; it only does something while the owner has the librarian turned on.
 */
import { z } from 'zod';

const isoTime = z.string();

/** A model the librarian can use, with its price in dollars per million tokens. */
export const LibrarianModel = z.object({
  id: z.string(),
  name: z.string(),
  inputPerMillion: z.number(),
  outputPerMillion: z.number(),
  /** One of the few Carrel suggests, with why */
  suggested: z.string().optional(),
});
export const LibrarianModelsResponse = z.object({ items: z.array(LibrarianModel) });

export const LibrarianSettings = z.object({
  /** Whether this server runs the agent service (AGENT_URL). Hide the librarian when it doesn't. */
  available: z.boolean(),
  /** The owner turned it on (needs a key) */
  on: z.boolean(),
  keySet: z.boolean(),
  /** e.g. "sk-or-…a1b2" */
  keyHint: z.string().optional(),
  /** The key comes from the server's OPENROUTER_API_KEY, so the app can't replace it */
  keyFromEnv: z.boolean().optional(),
  model: z.string(),
  /** What the model provider charged for chats this month, in dollars */
  monthUsd: z.number(),
});

export const PutLibrarianKeyRequest = z.object({ key: z.string().trim().min(8).max(500) });

export const LibrarianMemory = z.object({ text: z.string() });

/** Something the librarian did on the way to its answer, e.g. "Read Chapter 3 of Persuasion". */
export const ChatStep = z.object({
  id: z.string(),
  tool: z.string(),
  label: z.string(),
  status: z.enum(['running', 'done', 'failed']),
});

export const ChatMessage = z.object({
  id: z.string(),
  role: z.enum(['user', 'librarian']),
  /** Markdown. Citations are links such as [Chapter 3, paragraph 12](cite:1a2b3c4d-7-12). */
  text: z.string(),
  steps: z.array(ChatStep),
  status: z.enum(['running', 'done', 'stopped', 'failed']),
  /** Why it failed, to show the user */
  error: z.object({ code: z.string(), message: z.string() }).optional(),
  createdAt: isoTime,
});

/** The librarian waits for a yes or no before it changes something. */
export const ChatApproval = z.object({
  id: z.string(),
  actions: z.array(
    z.object({
      tool: z.string(),
      title: z.string(),
      /** What will change: [["Title", "Moby-Dick"], …] */
      details: z.array(z.tuple([z.string(), z.string()])),
    }),
  ),
});

export const Chat = z.object({
  id: z.string(),
  title: z.string(),
  /** The book it is about; none = the whole library */
  book: z.object({ id: z.string(), title: z.string() }).optional(),
  /** A reply is being written */
  running: z.boolean(),
  createdAt: isoTime,
  lastActivityAt: isoTime,
});
export const ChatDetail = Chat.extend({
  messages: z.array(ChatMessage),
  approval: ChatApproval.optional(),
  /** Book chats: whether answers stay within what the user has read */
  spoilerProtection: z.boolean().optional(),
});
export const ChatsResponse = z.object({ items: z.array(Chat) });
export const ChatsQuery = z.object({
  q: z.string().max(200).optional(),
  bookId: z.string().uuid().optional(),
});
export const CreateChatRequest = z.object({ bookId: z.string().uuid().optional() });
export const PatchChatRequest = z.object({ title: z.string().trim().min(1).max(200) });

/** Start a reply: to a message, or to the answer on an approval card (one yes or no per action). */
export const RunChatRequest = z.union([
  /** Answer the last message again, after a reply that failed or was stopped */
  z.object({ retry: z.literal(true) }),
  z.object({ message: z.string().trim().min(1).max(20_000) }),
  z.object({
    approval: z.object({ id: z.string(), approve: z.array(z.boolean()).min(1).max(20) }),
  }),
]);

/** Where a citation points, for opening the reader or the player there. */
export const Citation = z.object({
  bookId: z.string(),
  bookTitle: z.string(),
  editionId: z.string(),
  kind: z.enum(['ebook', 'audiobook']),
  chapterLabel: z.string(),
  paragraph: z.number(),
  /** Ebooks: the section, and the words to underline there */
  href: z.string().optional(),
  phrase: z.string().optional(),
  /** Audiobooks: the time in the book */
  audioMs: z.number().optional(),
});
/** `quote`: words quoted near the citation, tried in order; repeat the parameter for more. */
export const CitationQuery = z.object({
  quote: z.union([z.string(), z.array(z.string())]).optional(),
});

export type LibrarianModel = z.infer<typeof LibrarianModel>;
export type LibrarianModelsResponse = z.infer<typeof LibrarianModelsResponse>;
export type LibrarianSettings = z.infer<typeof LibrarianSettings>;
export type LibrarianMemory = z.infer<typeof LibrarianMemory>;
export type ChatStep = z.infer<typeof ChatStep>;
export type ChatMessage = z.infer<typeof ChatMessage>;
export type ChatApproval = z.infer<typeof ChatApproval>;
export type Chat = z.infer<typeof Chat>;
export type ChatDetail = z.infer<typeof ChatDetail>;
export type ChatsResponse = z.infer<typeof ChatsResponse>;
export type ChatsQuery = z.infer<typeof ChatsQuery>;
export type CreateChatRequest = z.infer<typeof CreateChatRequest>;
export type PatchChatRequest = z.infer<typeof PatchChatRequest>;
export type RunChatRequest = z.infer<typeof RunChatRequest>;
export type Citation = z.infer<typeof Citation>;

// ---------------------------------------------------------------------------- the stream

/**
 * A reply streams as server-sent events in the format LangChain's `useStream` reads (the Agent
 * Server's run streams), written by Carrel itself so installed apps don't depend on its agent's
 * version. `values` holds the conversation; it comes first, and again when the reply is finished.
 */
export interface StreamMessage {
  type: 'human' | 'ai';
  id: string;
  content: string;
  additional_kwargs: { carrel: Omit<ChatMessage, 'id' | 'role' | 'text'> };
}
export type ChatStreamEvent =
  | { event: 'metadata'; data: { run_id: string } }
  | {
      event: 'values';
      data: { messages: StreamMessage[]; __interrupt__?: { id: string; value: ChatApproval }[] };
    }
  /** More text for the reply with this id */
  | {
      event: 'messages';
      data: [{ type: 'AIMessageChunk'; id: string; content: string }, Record<string, unknown>];
    }
  /** The steps of the reply so far */
  | { event: 'custom'; data: { type: 'steps'; messageId: string; steps: ChatStep[] } }
  | { event: 'error'; data: { error: string; message: string } };

export const toStreamMessage = (m: ChatMessage): StreamMessage => ({
  type: m.role === 'user' ? 'human' : 'ai',
  id: m.id,
  content: m.text,
  additional_kwargs: {
    carrel: {
      steps: m.steps,
      status: m.status,
      createdAt: m.createdAt,
      ...(m.error ? { error: m.error } : {}),
    },
  },
});

/** A chat's first title: the first line of the first message, cut at a word. */
export function chatTitleFrom(message: string): string {
  const line = message.trim().split('\n')[0]!.replace(/\s+/g, ' ');
  if (line.length <= 60) return line;
  return `${line.slice(0, 60).replace(/\s+\S*$/, '')}…`;
}

// ---------------------------------------------------------------------------- citations

export const CITE_SCHEME = 'cite:';
const CITE_CODE = /^([0-9a-f]{8})-(\d{1,5})-(\d{1,6})$/;

/** A citation's code: the edition's first characters, chapter number, paragraph number. */
export const citeCode = (editionId: string, chapter: number, paragraph: number) =>
  `${editionId.slice(0, 8)}-${chapter}-${paragraph}`;

export function parseCiteCode(
  code: string,
): { edition: string; chapter: number; paragraph: number } | null {
  const m = CITE_CODE.exec(code);
  return m ? { edition: m[1]!, chapter: Number(m[2]), paragraph: Number(m[3]) } : null;
}

/**
 * Opening the book at a citation or a search hit is a visit: the reading place stays where it was
 * until the reader has read on from there for a few pages (a hundredth of the book).
 */
export const readOnFrom = (visited: number, now: number) => Math.abs(now - visited) >= 0.01;

/** The words in quotation marks in a paragraph of an answer, longest first. */
export function quotesIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/“([^”]{3,400})”|"([^"\n]{3,400})"/g)) {
    // “Call me Ishmael.” and “a damp … November” should still be found in the book.
    for (const part of (m[1] ?? m[2] ?? '').split(/\s*(?:…|\.\.\.)\s*/)) {
      const words = part.replace(/^[\s,;:.]+|[\s,;:.!?]+$/g, '');
      if (words.length >= 3) out.add(words);
    }
  }
  return [...out].sort((a, b) => b.length - a.length).slice(0, 5);
}

/** "$2 in, $10 out per million tokens", or "Free" */
export function modelPrice(m: LibrarianModel): string {
  const usd = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(n < 0.1 ? 3 : 2)}`);
  if (!m.inputPerMillion && !m.outputPerMillion) return 'Free';
  return `${usd(m.inputPerMillion)} in, ${usd(m.outputPerMillion)} out per million tokens`;
}

/** "Frankenstein" for "Frankenstein; or, The Modern Prometheus": short enough for a button or a box. */
export function shortTitle(title: string): string {
  const main = title.split(/[:;(]| [-–—] /)[0]!.trim() || title;
  return main.length <= 32 ? main : `${main.slice(0, 32).replace(/\s+\S*$/, '')}…`;
}

/** While an answer is still coming in, a link that isn't complete yet stays hidden. */
export const hideOpenLink = (text: string) => text.replace(/\[[^\]]*(?:\](?:\([^)]*)?)?$/, '');

/** The steps to show: the same thing done twice in a row counts once. */
export const shownSteps = (steps: ChatStep[]) =>
  steps.filter((s, i) => steps[i + 1]?.label !== s.label);

/** The chat list's groups: today, the last seven days, and the rest. Empty groups are left out. */
export function groupChats(chats: Chat[], now = new Date()): { title: string; items: Chat[] }[] {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const at = (c: Chat) => new Date(c.lastActivityAt).getTime();
  const week = midnight - 6 * 86_400_000;
  return [
    { title: 'Today', items: chats.filter((c) => at(c) >= midnight) },
    { title: 'This week', items: chats.filter((c) => at(c) < midnight && at(c) >= week) },
    { title: 'Earlier', items: chats.filter((c) => at(c) < week) },
  ].filter((g) => g.items.length);
}

/** A chat about the whole library is picked up again for half a day. */
const RESUME_MS = 12 * 3600_000;

/** The chat to go on with, given the latest ones: a book's last chat, or a recent one about the library. */
export function chatToResume(chats: Chat[], bookId?: string, now = Date.now()): Chat | undefined {
  return bookId
    ? chats.find((c) => c.book?.id === bookId)
    : chats.find((c) => !c.book && now - new Date(c.lastActivityAt).getTime() < RESUME_MS);
}

// ---------------------------------------------------------------------------- suggestions

/** What an empty chat offers. Tapping one sends exactly its words. */
export function chatSuggestions(scope: {
  book?: { started: boolean; finished: boolean; hasText: boolean };
}): string[] {
  const { book } = scope;
  if (!book)
    return [
      'What should I read next?',
      'What have I been reading lately?',
      'Find a passage I half remember',
    ];
  if (!book.hasText) return ['What is this book about?'];
  if (book.finished)
    return ['Sum up the whole book', 'Make flashcards', 'What are its main ideas?'];
  if (book.started) return ['Recap so far', 'Make flashcards', 'Who is who so far?'];
  return ['What is this book about?', 'How long would it take me to read?'];
}
