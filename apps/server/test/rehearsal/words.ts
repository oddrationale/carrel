/** Part of run.ts: what agents are told in other words than before. */

/** The answer of the version before in the new words, by tool (its name in the version before). All the rest of the answer must still be the same. */
export interface Reworded {
  old: (text: string) => string;
  /** For what the old answer didn't say: leaves it out of the new one */
  now?: (text: string) => string;
}

const each =
  (...changes: ((text: string) => string)[]) =>
  (text: string) =>
    changes.reduce((t, change) => change(t), text);

// Since 0.16 ids are short, but for those in links and of jobs. (Two books whose ids begin alike would show here.)
const short = (text: string) =>
  text.replace(
    /https?:\S+|job_id: \S+|([0-9a-f]{8})(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
    (all: string, start?: string) => start ?? all,
  );
/** Only in the lines above a text of the user's or a book's */
const shortAbove = (text: string) => {
  const [head, ...rest] = text.split('\n\n');
  return [short(head!), ...rest].join('\n\n');
};
// A book has its id in front.
const books = (text: string) =>
  text.replace(/^( *)- (“[^”]*” by .*) · book_id: ([0-9a-f]{8})/gm, '$1[$3] $2');
const noDeckId = (text: string) => text.replace(/ · deck_id: \S+/g, '');
/** It says how many more there are. `total` finds how many there are in all. */
const more = (total: RegExp) => (text: string) =>
  text.replace(/^More: call again with offset=(\d+)\.$/m, (_, end: string) => {
    const all = Number(total.exec(text)![1]!.replaceAll(',', ''));
    return `${(all - Number(end)).toLocaleString('en-US')} more: call again with offset=${end}.`;
  });
/** What is being read isn't among what is new a second time. */
const onlyOnce = (text: string) => {
  const [head, list] = text.split('\nRecently added:\n');
  if (!list) return text;
  const [added, ...rest] = list.split('\n\n');
  const fresh = added!.split('\n').filter((l) => !head!.includes(l));
  return `${head}\nRecently added:\n${[fresh.join('\n') || 'Nothing yet.', ...rest].join('\n\n')}`;
};
/** The overview ends with what to do about an old list of tools. */
const noOldListAdvice = (text: string) =>
  text.replace(
    '\n\nIds are short on purpose and work as they are. If this app won’t send one, or a tool is missing, it has an old list of Carrel’s tools: ask the user to refresh or reconnect Carrel in this app and start a new chat.',
    '',
  );
const IN_REVIEW = 'in review';
const cards = (text: string) =>
  text
    .replace(/due today\. (http\S+)$/m, 'due today. Each has its card_id in front. $1')
    .replace(
      /^- Q: ([^]*?)\n  A: ([^]*?)\n  (.*?)(new|learning|review|relearning)( · suspended)? · card_id: ([0-9a-f]{8})$/gm,
      (_, q, a, from, state, aside, id) =>
        `[${id}] ${q}\n  → ${a}\n  ${from}${aside ? 'suspended' : state === 'new' ? 'new' : IN_REVIEW}`,
    );

/** PDFs have text too, and a book with only a PDF says when it hasn't been read yet (0.19). */
const noPdfText = (text: string) =>
  text.startsWith('This book has no text to read here: no EPUB or PDF,') ||
  text.startsWith('Carrel hasn’t read the text of this PDF yet.')
    ? 'This book has no text to read here: no EPUB, and no transcript of its audiobook. Its files can be downloaded with get_download_links.'
    : text;

/** It says who can see the book, and each edition where they differ. */
const noSeenBy = (text: string) =>
  text.replace(/^Who can see it: .*\n/m, '').replace(/ · who can see it: .*$/gm, '');

/** Errors in the short words they have now. */
export const shorterErrors = (message: unknown) =>
  message === 'That item wasn’t found.' ? 'Item not found.' : message;

export const NEW_WORDS: Record<string, Reworded> = {
  // (Since there are shelves of the shared library, 0.10, it says whose these are.)
  'tool library_overview': {
    old: each(
      (t) => t.replace(/^Shelves:$/m, 'The user’s own shelves, which only they see:'),
      short,
      books,
      onlyOnce,
      // (Also here: a version before may say it already.)
      noOldListAdvice,
    ),
    now: noOldListAdvice,
  },
  'tool list_shelves': {
    old: each(
      (t) => (t.startsWith('- ') ? `The user’s own shelves, which only they see:\n${t}` : t),
      short,
    ),
  },
  'tool list_authors': { old: short },
  'tool list_decks': { old: each(noDeckId, short) },
  'tool list_books': { old: each(short, books, more(/^([\d,]+) books?/)) },
  // Above passages it lists ten books, and says when there are more.
  'tool search_library': {
    old: each(short, books, more(/^Passages \(.* of (\d+)/m)),
    now: (t) => t.replace(/^There are more: call again with books_only\.\n/m, ''),
  },
  'tool get_book': {
    old: each((t) => t.replace(/^Shelves: /m, 'On the user’s own shelves: '), noDeckId, short),
    now: noSeenBy,
  },
  'tool get_contents': {
    old: each(short, (t) =>
      t.replace(
        'These numbers count every section, front matter included. Use them in tool calls; call chapters by their names with the user.',
        'The numbers are for tool calls and count every section. With the user, call chapters by their names.',
      ),
    ),
    now: noPdfText,
  },
  'tool read_text': { old: shortAbove, now: noPdfText },
  'tool get_notes': { old: each(shortAbove, (t) => String(shorterErrors(t))) },
  // It says of each card when it is due.
  'tool get_deck': {
    old: each(short, cards, more(/^“[^”]*”: ([\d,]+) cards?/)),
    now: (t) => t.replace(/(due now|not due until [\d-]+)$/gm, IN_REVIEW),
  },
  // The link to a book is left out where nothing is cited, and what a scan found names the tools there are now.
  'tool job_status': {
    old: each(
      short,
      books,
      (t) => t.replace(/\nIn the app: \S+\/books\/\S+$/, ''),
      (t) =>
        t
          .replaceAll('list_books with sort "added"', 'search_library with sort "added"')
          .replaceAll('list_needs_a_look', 'list_upkeep, needs_a_look')
          .replaceAll('Correct it with update_book.', 'Correct it with update_details.'),
    ),
  },
};
