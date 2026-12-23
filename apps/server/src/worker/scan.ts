/**
 * Walk a source folder and group files into importable units:
 * one EPUB/PDF/other ebook file, one M4B/M4A file, or a folder of MP3s (natural sort).
 */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { clip, LONGEST, naturalCompare } from '../lib/normalize.js';

export type UnitKind = 'ebook' | 'audiobook';
export type UnitFormat = 'epub' | 'pdf' | 'm4b' | 'mp3' | 'm4a' | 'kfx' | 'other';

export interface ScannedFile {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface Unit {
  kind: UnitKind;
  format: UnitFormat;
  /** primary path: the file, or the folder for multi-file audiobooks */
  path: string;
  dir: string;
  files: ScannedFile[];
  /** metadata.opf beside the file (Calibre) */
  calibreOpf?: string;
  /** cover image found in the folder (audiobooks and Calibre's ebook folders) */
  folderCover?: string;
  /** Libation-style [ASIN] in the folder name */
  asin?: string;
}

export const EBOOK_EXT: Record<string, UnitFormat> = {
  '.epub': 'epub',
  '.pdf': 'pdf',
  '.kfx': 'kfx',
  '.azw': 'kfx',
  '.azw3': 'kfx',
  '.mobi': 'other',
};
export const AUDIO_EXT = new Set(['.mp3', '.m4a', '.m4b', '.aac', '.ogg', '.opus', '.flac']);
/** The format of an audiobook made of files with these extensions. */
export function audioFormat(exts: string[]): UnitFormat {
  if (exts.every((e) => e === '.m4b')) return 'm4b';
  if (exts.every((e) => e === '.mp3')) return 'mp3';
  if (exts.every((e) => e === '.m4a')) return 'm4a';
  if (exts.length > 1 && exts.filter((e) => e === '.mp3').length > exts.length / 2) return 'mp3';
  return 'other';
}

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);

async function listDir(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

export async function walkUnits(root: string, opts: { maxDepth?: number } = {}): Promise<Unit[]> {
  const units: Unit[] = [];
  const maxDepth = opts.maxDepth ?? 12;

  async function visit(dir: string, depth: number) {
    const entries = await listDir(dir);
    const files: ScannedFile[] = [];
    const subdirs: string[] = [];
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.endsWith('.part')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) subdirs.push(p);
      else if (e.isFile()) {
        const st = await stat(p).catch(() => null);
        if (st) files.push({ path: p, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
    files.sort((a, b) => naturalCompare(path.basename(a.path), path.basename(b.path)));
    const ext = (f: ScannedFile) => path.extname(f.path).toLowerCase();
    const opf = files.find((f) => path.basename(f.path).toLowerCase() === 'metadata.opf');
    const images = files.filter((f) => IMAGE_EXT.has(ext(f)));
    const cover =
      images.find((f) => /^(cover|folder)\./i.test(path.basename(f.path))) ??
      images.find((f) => /cover|folder/i.test(path.basename(f.path))) ??
      images[0];
    const asin = /\[([A-Z0-9]{10})\]/.exec(path.basename(dir))?.[1];
    const base = { dir, ...(opf ? { calibreOpf: opf.path } : {}), ...(asin ? { asin } : {}) };

    // Calibre keeps one book per folder, so its cover is this book's; in other folders it could be anything.
    const calibreCover = opf && cover ? { folderCover: cover.path } : {};
    for (const f of files) {
      const fmt = EBOOK_EXT[ext(f)];
      if (fmt)
        units.push({
          ...base,
          ...calibreCover,
          kind: 'ebook',
          format: fmt,
          path: f.path,
          files: [f],
        });
    }
    const audio = files.filter((f) => AUDIO_EXT.has(ext(f)));
    const m4b = audio.filter((f) => ext(f) === '.m4b');
    const rest = audio.filter((f) => ext(f) !== '.m4b');
    const withCover = cover ? { folderCover: cover.path } : {};
    for (const f of m4b)
      units.push({
        ...base,
        ...withCover,
        kind: 'audiobook',
        format: 'm4b',
        path: f.path,
        files: [f],
      });
    if (rest.length === 1) {
      const f = rest[0]!;
      const fmt: UnitFormat = ext(f) === '.mp3' ? 'mp3' : ext(f) === '.m4a' ? 'm4a' : 'other';
      units.push({
        ...base,
        ...withCover,
        kind: 'audiobook',
        format: fmt,
        path: f.path,
        files: [f],
      });
    } else if (rest.length > 1) {
      const mp3s = rest.filter((f) => ext(f) === '.mp3').length;
      const fmt: UnitFormat =
        mp3s === rest.length ? 'mp3' : rest.every((f) => ext(f) === '.m4a') ? 'm4a' : 'other';
      units.push({ ...base, ...withCover, kind: 'audiobook', format: fmt, path: dir, files: rest });
    }
    if (depth < maxDepth) for (const s of subdirs.sort(naturalCompare)) await visit(s, depth + 1);
  }

  await visit(root, 0);
  return units;
}

const NAME = String.raw`(?:\p{Lu}[\p{L}'’.-]*|de|del|der|van|von|la|le|di|da)`;
/** "Read by Jim Dale", and not "read by the author" or "read by new generations". */
const READ_BY = new RegExp(
  String.raw`\b[Rr]ead by (\p{Lu}[\p{L}'’.-]*(?:(?:,? and | & |, | )${NAME})*)`,
  'u',
);

/**
 * The narrator from audio tags (lowercased keys). Audible downloads (Libation, OpenAudible)
 * put the narrator in "composer" (author-narrated books included), so use it unless the
 * file has no other author tag and "composer" is standing in for the author.
 */
export function narratorFromTags(
  t: Record<string, string | undefined>,
  audible = false,
): string | undefined {
  const named = t.narrator ?? t.performer;
  if (named) return named;
  const hasAuthorTag = !!(t.album_artist ?? t.artist ?? t.author);
  const composer = hasAuthorTag ? t.composer?.trim() || undefined : undefined;
  if (audible && composer) return composer;
  const said = READ_BY.exec(t.comment ?? t.description ?? '')?.[1]?.replace(/\.$/, '');
  return said ?? composer;
}

/** Turn a file or folder name into a readable title guess. */
export function titleFromName(name: string): string {
  let s = path.basename(name).replace(/\.[a-z0-9]{2,5}$/i, '');
  s = s.replace(/\[[A-Z0-9]{10}\]/g, '');
  s = s.replace(/^pg\d+[-_ ]/i, '');
  s = s.replace(/[_]+/g, ' ').replace(/\s+-\s+/g, ' - ');
  if (!/\s/.test(s) && /-/.test(s)) s = s.replace(/-/g, ' ');
  s = s.replace(/^\d{1,3}[\s.-]+/, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s.replace(/\b([a-z])/g, (m, c: string, i: number) => (i === 0 ? c.toUpperCase() : m));
}

/** Folder names that say nothing about the book. */
export function isGenericFolderName(name: string): boolean {
  return (
    /^(cd|disc|disk|part|vol|volume)\s*\d+$/i.test(name.trim()) ||
    /^(mp3|audio|audiobook|audiobooks|files|tracks|unknown)$/i.test(name.trim())
  );
}

/** Readable chapter title from a track tag or file name ("wonderland_ch_01_64kb" -> "Chapter 1"). */
export function chapterTitleFrom(
  tagTitle: string | undefined,
  fileName: string,
  index: number,
): string {
  const stem = path.basename(fileName).replace(/\.[a-z0-9]{2,5}$/i, '');
  const t = tagTitle && clip(tagTitle.trim(), LONGEST.title);
  if (t && /\s/.test(t) && t !== stem) return t;
  const clean = (t || stem)
    .replace(/_?64kb$/i, '')
    .replace(/[_]+/g, ' ')
    .trim();
  const ch = /\b(?:ch|chap|chapter)\s*0*(\d+)\b/i.exec(clean);
  if (ch) return `Chapter ${Number(ch[1])}`;
  if (/\s/.test(clean) && /[a-z]{3,}/i.test(clean)) return clean;
  return `Track ${index + 1}`;
}
