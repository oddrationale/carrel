/**
 * The librarian's tools and skills, both from Carrel's MCP server: the same ones outside agents use.
 * This file picks the ones that make sense in a chat, says which need the user's yes first, and puts
 * each call into words for the apps.
 */
import { MCPAdapter } from '@langchain/mcp-adapters';
import type { StructuredTool } from '@langchain/core/tools';
import type { ApprovalAction } from './protocol.js';

/** Files move through a sandbox, which this profile doesn't have, and job tools only serve files. */
const NEEDS_SANDBOX = new Set([
  'get_download_links',
  'create_upload_link',
  'add_book',
  'add_edition',
  'add_chapter_audio',
  'add_read_along',
  'add_transcript',
]);

/**
 * Tools that change something that was there before ask first. Adding (cards, notes, shelves) doesn't:
 * the user asked for it, and it is easy to undo in the app.
 */
export const ASKS_FIRST: Record<string, string> = {
  update_book: 'Change this book’s details',
  update_edition: 'Change this edition',
  update_notes: 'Save a new version of these notes',
  move_into_book: 'Move books into another book',
  separate_edition: 'Make this edition a book of its own',
  remove_from_shelf: 'Take books off a shelf',
  back_up: 'Back up the library now',
};

export interface Toolbox {
  tools: StructuredTool[];
  /** Skill files by path: /skills/<name>/SKILL.md → text */
  skills: Map<string, string>;
  close(): Promise<void>;
}

const SKILL_URI = /^(skill:\/\/(?:[^/]+\/)*?([a-z0-9-]+)\/)SKILL\.md$/;
/** Files of its own a skill points to, e.g. references/templates.md */
const OWN_FILE = /\b(?:references|assets|scripts)\/[\w./-]*\w/g;

/** The skills this agent can follow, with the files they refer to. */
async function loadSkills(adapter: MCPAdapter, canRunScripts: boolean) {
  const files = new Map<string, string>();
  const { carrel = [] } = await adapter.listResources('carrel');
  const read = async (uri: string) => {
    const [content] = await adapter.readResource('carrel', uri);
    return content && 'text' in content ? String(content.text) : '';
  };
  await Promise.all(
    carrel.map(async (r) => {
      const m = SKILL_URI.exec(r.uri);
      if (!m) return;
      const text = await read(r.uri);
      const own = [...new Set(text.match(OWN_FILE) ?? [])];
      if (!text || (!canRunScripts && own.some((f) => f.startsWith('scripts/')))) return;
      files.set(`/skills/${m[2]}/SKILL.md`, text);
      for (const f of own) {
        const body = await read(m[1] + f).catch(() => '');
        if (body) files.set(`/skills/${m[2]}/${f}`, body);
      }
    }),
  );
  return files;
}

export async function connectTools(
  carrel: { mcpUrl: string; token: string },
  opts: { canRunScripts: boolean },
): Promise<Toolbox> {
  const adapter = new MCPAdapter({
    prefixToolNameWithServerName: false,
    servers: {
      carrel: { url: carrel.mcpUrl, headers: { Authorization: `Bearer ${carrel.token}` } },
    },
  });
  try {
    const [all, skills] = await Promise.all([
      adapter.listTools(),
      loadSkills(adapter, opts.canRunScripts),
    ]);
    return {
      tools: all.filter((t) => opts.canRunScripts || !NEEDS_SANDBOX.has(t.name)),
      skills,
      close: () => adapter.close(),
    };
  } catch (e) {
    await adapter.close().catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------------------- in words

type Args = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const list = (v: unknown) => (Array.isArray(v) ? v.length : 0);
const n = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** What the agent is doing, for the line above its answer. `result` is there once it has finished. */
export function stepLabel(tool: string, args: Args, result?: string): string | null {
  const done = result !== undefined;
  // read_text starts with: “Title”, Chapter 3 (chapter 7 of 40), paragraphs 1–20 of 31
  const read = /^“(.+?)”, (.+?) \(chapter \d+ of \d+\)/.exec(result ?? '');
  switch (tool) {
    case 'search_library':
      return `${done ? 'Searched' : 'Searching'} for “${str(args.query) ?? ''}”`;
    case 'read_text':
      return read ? `Read ${read[2]} of ${read[1]}` : done ? 'Read a chapter' : 'Reading';
    case 'get_contents':
      return done ? 'Looked at the chapters' : 'Looking at the chapters';
    case 'get_book':
    case 'list_books':
    case 'list_authors':
    case 'list_shelves':
    case 'library_overview':
      return done ? 'Looked in the library' : 'Looking in the library';
    case 'get_notes':
      return done ? 'Read your notes' : 'Reading your notes';
    case 'get_deck':
    case 'list_decks':
      return done ? 'Looked at your flashcards' : 'Looking at your flashcards';
    case 'add_cards':
      return done
        ? `Added ${n(list(args.cards), 'flashcard')}`
        : `Adding ${n(list(args.cards), 'flashcard')}`;
    case 'update_card':
      return done ? 'Changed a flashcard' : 'Changing a flashcard';
    case 'create_shelf':
      return `${done ? 'Made' : 'Making'} the shelf “${str(args.name) ?? ''}”`;
    case 'add_to_shelf':
      return done ? 'Put books on a shelf' : 'Putting books on a shelf';
    case 'save_notes':
      return `${done ? 'Saved' : 'Saving'} “${str(args.title) ?? 'notes'}”`;
    case 'read_file': {
      const path = str(args.file_path) ?? '';
      if (path.startsWith('/memories/')) return null;
      return path.startsWith('/skills/')
        ? done
          ? 'Checked how to do this'
          : 'Checking how to do this'
        : null;
    }
    case 'write_file':
    case 'edit_file':
      return str(args.file_path)?.startsWith('/memories/')
        ? done
          ? 'Remembered this for next time'
          : 'Remembering this'
        : null;
    case 'ls':
    case 'glob':
    case 'grep':
      return null;
    default: {
      const asks = ASKS_FIRST[tool];
      if (asks) return asks;
      const words = tool.replace(/_/g, ' ');
      return words[0]!.toUpperCase() + words.slice(1);
    }
  }
}

const DETAIL_LABELS: Record<string, string> = {
  title: 'Title',
  authors: 'Authors',
  year: 'Year',
  series: 'Series',
  series_index: 'Number in series',
  description: 'Description',
  language: 'Language',
  narrators: 'Narrators',
  extent: 'Length',
  as: 'As',
  kind: 'Kind',
  body: 'Text',
};

/** An approval card: what will change, without the ids. */
export function approvalAction(tool: string, args: Args): ApprovalAction {
  const details: [string, string][] = [];
  for (const [key, value] of Object.entries(args)) {
    if (/(^|_)ids?$/.test(key) || value === null || value === undefined) continue;
    const text = Array.isArray(value)
      ? value.every((v) => typeof v !== 'object')
        ? value.join(', ')
        : `${value.length}`
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value as string | number | boolean);
    const words = key.replace(/_/g, ' ');
    details.push([
      DETAIL_LABELS[key] ?? words[0]!.toUpperCase() + words.slice(1),
      text.length > 300 ? `${text.slice(0, 300)}…` : text,
    ]);
  }
  return { tool, title: ASKS_FIRST[tool] ?? tool, details };
}
