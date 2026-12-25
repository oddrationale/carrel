/** How the MCP tools write things down: short plain text with ids, sized for a model. */
import type { BookSummary, Edition, Provenance, Shelf } from '@carrel/shared';
import {
  derivedKindLabel,
  editionName,
  editionProvenance,
  extentLabel,
  fileSize,
  othersProvenanceLine,
  provenanceLine,
} from '@carrel/shared';
import { inQuotes, plain } from '../lib/names.js';
import { idOf } from './ids.js';

export { fileSize, inQuotes, plain };
/** “Emma”, or with something that belongs to it: “Emma by Jane Austen”. */
export const quoted = (name: string, more = ''): string =>
  `“${[name, more].filter(Boolean).map(inQuotes).join(' ')}”`;

export const percent = (f: number) => `${Math.round(f * 100)}%`;

/** 1:02:10 */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export const authorsOf = (b: { authors: { name: string }[] }) =>
  plain(b.authors.map((a) => a.name).join(', ')) || 'Unknown author';

/** Who else sees a book, when anyone does. */
export const sharingOf = (b: BookSummary): string =>
  b.sharedBy
    ? `shared by ${plain(b.sharedBy.name)}, only they can change it`
    : b.shared
      ? 'the user shares it with everyone on this server'
      : '';

/** `[book_id] “Title” by Author · …`: the id in front, without its name, since lists have many. `bookId` says so. */
export function bookLine(b: BookSummary): string {
  const kinds = [b.hasEbook && 'ebook', b.hasAudiobook && 'audiobook'].filter(Boolean).join(' + ');
  const place = b.progress
    ? ` · ${b.progress.kind === 'ebook' ? 'reading' : 'listening'}, ${percent(b.progress.fraction)} (${plain(b.progress.label)})`
    : '';
  return `[${idOf('book', b.id)}] ${quoted(b.title)} by ${authorsOf(b)}${b.year ? ` (${b.year})` : ''} · ${kinds}${place}${sharingOf(b) ? ` · ${sharingOf(b)}` : ''}`;
}

/** The last line of a list that has more. */
export const moreFrom = (end: number, total: number): string =>
  end < total ? `${count(total - end, 'more', 'more')}: call again with offset=${end}.` : '';

/** “the shared shelf “History””, in a sentence. */
export const theShelf = (s: { name: string; shared?: boolean | undefined }) =>
  `the ${s.shared ? 'shared ' : ''}shelf ${quoted(s.name)}`;

/** Shelves, and which library they are in. */
export function shelfLines(shelves: Shelf[]): string {
  const list = (title: string, some: Shelf[]) =>
    some.length
      ? `${title}\n${some
          .map(
            (s) =>
              `- ${quoted(s.name)} (${count(s.bookCount, 'book')})${s.madeBy ? ` · made by ${plain(s.madeBy.name)}` : ''}${s.canChange ? '' : ' · the user can’t rename or delete it'} · shelf_id: ${idOf('shelf', s.id)}`,
          )
          .join('\n')}`
      : '';
  return [
    list(
      'The user’s own shelves, which only they see:',
      shelves.filter((s) => !s.shared),
    ),
    list(
      'Shelves of the shared library, which everyone on this server sees:',
      shelves.filter((s) => s.shared),
    ),
  ]
    .filter(Boolean)
    .join('\n');
}

const withCost = (s: string, p: Provenance | undefined): string =>
  p?.costUsd ? `${plain(s)}, cost $${p.costUsd.toFixed(2)}` : plain(s);
export const madeLine = (p: Provenance | undefined): string => withCost(provenanceLine(p), p);
/** For what someone else shared, which may be nothing. */
export const othersMadeLine = (p: Provenance | undefined): string => plain(othersProvenanceLine(p));

/** Whose file it is, when it isn't the book's own, and who else sees it. */
function addedOf(e: Edition): string {
  if (e.hiddenByOwner) return 'the user added it, and the book’s owner hides it from others';
  if (e.yours)
    return e.shared
      ? 'the user added it and shares it with everyone who sees the book'
      : 'the user added it, and only they see it';
  const who = e.addedBy ? `${plain(e.addedBy.name)} added it` : '';
  if (e.hidden)
    return who ? `${who} and the user hid it` : 'hidden from others until the user shows it';
  return who && `${who}, only they can change it`;
}

/** `book` when it's at hand: then nothing on someone else's book says that the user added it. */
export function editionLine(e: Edition, book: Pick<BookSummary, 'sharedBy'> = {}): string {
  const parts = [
    quoted(e.title),
    plain(editionName({ ...e, extent: 'full' })),
    extentLabel(e) ? `${extentLabel(e).toLowerCase()}, not the full book` : '',
    addedOf(e),
    e.kind === 'ebook' ? (e.pageCount ? `${e.pageCount} pages` : '') : '',
    e.kind === 'audiobook' ? `${clock(e.durationMs ?? 0)} long, ${e.format.toUpperCase()}` : '',
    e.hasTranscript ? 'has a transcript' : '',
    withCost(editionProvenance(book, e), e.provenance),
    e.sourceEditionId ? `made from edition ${idOf('edition', e.sourceEditionId)}` : '',
    e.progress ? `at ${percent(e.progress.fraction)} (${plain(e.progress.label)})` : '',
    `edition_id: ${idOf('edition', e.id)}`,
  ];
  return parts.filter(Boolean).join(' · ');
}

export const kindLabel = (kind: string) => plain(derivedKindLabel(kind));

/** Search snippets are HTML with <mark>; show the hits as **bold** plain text. */
export const plainSnippet = (html: string) =>
  html
    .replace(/<\/?mark>/g, '**')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

export const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const CLIENTS: [RegExp, string][] = [
  [/^claude[-_ ]code/i, 'Claude Code'],
  [/^codex/i, 'Codex'],
  [/^claude/i, 'Claude'],
  [/^chatgpt|^openai/i, 'ChatGPT'],
];
/** "claude-code" → "Claude Code"; an app Carrel doesn't know keeps the name it gave. */
export function clientName(info: { name?: unknown; title?: unknown } | undefined): string | null {
  const name = typeof info?.name === 'string' ? info.name.trim() : '';
  for (const [re, label] of CLIENTS) if (re.test(name)) return label;
  const title = typeof info?.title === 'string' ? info.title.trim() : '';
  // oxlint-disable-next-line no-control-regex -- a client-supplied name shown in the apps
  return (title || name).replace(/[\u0000-\u001f]/g, '').slice(0, 100) || null;
}

/** For an agent whose app kept the list of tools from when it was connected. */
export const OLD_LIST =
  'it has an old list of Carrel’s tools: ask the user to refresh or reconnect Carrel in this app and start a new chat.';
