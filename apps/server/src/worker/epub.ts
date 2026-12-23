/**
 * EPUB parsing: OPF metadata, cover, TOC (nav or NCX), and paragraph text for full-text search.
 * hrefs are paths inside the EPUB zip (e.g. "OEBPS/text/ch01.xhtml#c1"), which is what foliate-js resolves.
 */
import { clip, LONGEST } from '../lib/normalize.js';
import { XMLParser } from 'fast-xml-parser';
import { Parser } from 'htmlparser2';
import path from 'node:path';
import { Zip, type ZipLimits } from './zip.js';

/** Years that tools write when they don't know the date: Calibre's 0101-01-01 (0100-12-31 in some time zones), 0001 and 0000. */
const PLACEHOLDER_YEARS = new Set([0, 1, 100, 101]);

/** The year in a metadata date, or undefined when there's none or it's a stand-in for "unknown". */
export function publicationYear(date: string | undefined): number | undefined {
  const m = /\d{4}/.exec(date ?? '');
  if (!m) return undefined;
  const year = Number(m[0]);
  return PLACEHOLDER_YEARS.has(year) || year > new Date().getFullYear() + 5 ? undefined : year;
}

export interface BookMeta {
  title?: string;
  authors: string[];
  narrators: string[];
  year?: number;
  description?: string;
  language?: string;
  identifiers: Record<string, string>;
  series?: { name: string; index?: number };
  tags: string[];
}

export interface EpubSegment {
  spineIndex: number;
  spineHref: string;
  para: number;
  chapterLabel: string;
  text: string;
}

export interface EpubResult {
  meta: BookMeta;
  toc: { label: string; href: string; level: number }[];
  spine: { href: string; chars: number; label: string }[];
  segments: EpubSegment[];
  cover?: { data: Uint8Array; ext: string };
}

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  textNodeName: '#text',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) =>
    [
      'item',
      'itemref',
      'creator',
      'contributor',
      'identifier',
      'subject',
      'meta',
      'navPoint',
      'title',
      'date',
      'rootfile',
      'description',
      'language',
    ].includes(name),
});

type XNode = Record<string, unknown>;

function text(v: unknown): string | undefined {
  if (v == null) return undefined;
  if (typeof v === 'string') return v.trim() || undefined;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return text(v[0]);
  if (typeof v === 'object') return text((v as XNode)['#text']);
  return undefined;
}

function arr<T = XNode>(v: unknown): T[] {
  if (v == null) return [];
  return (Array.isArray(v) ? v : [v]) as T[];
}

function stripHtml(s: string): string {
  return (
    s
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      // Last, so that the text "&amp;lt;" becomes "&lt;" and not "<".
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** Parse OPF <metadata> (also used for Calibre's metadata.opf). */
export function parseOpfMetadata(opfXml: string): { meta: BookMeta; doc: XNode } {
  const doc = xml.parse(opfXml) as XNode;
  const pkg = (doc.package ?? {}) as XNode;
  const md = (pkg.metadata ?? {}) as XNode;
  const metas = arr<XNode>(md.meta);
  // EPUB3 refines: <meta refines="#id" property="role">aut</meta>
  const refines = new Map<string, Record<string, string>>();
  // A creator can have several roles (Standard Ebooks gives Melville ann, aut and dto), so roles are kept as a list.
  const refinedRoles = new Map<string, string[]>();
  for (const m of metas) {
    const r = m['@_refines'];
    const prop = m['@_property'];
    if (typeof r === 'string' && typeof prop === 'string') {
      const key = r.replace(/^#/, '');
      const entry = refines.get(key) ?? {};
      entry[prop] = text(m) ?? '';
      refines.set(key, entry);
      if (prop === 'role')
        refinedRoles.set(key, [...(refinedRoles.get(key) ?? []), (text(m) ?? '').toLowerCase()]);
    }
  }
  const authors: string[] = [];
  const narrators: string[] = [];
  for (const c of [...arr<XNode | string>(md.creator), ...arr<XNode | string>(md.contributor)]) {
    const name = text(c);
    if (!name) continue;
    const obj = typeof c === 'object' ? c : {};
    const id = obj['@_id'] as string | undefined;
    const attrRole = obj['@_role'] as string | undefined;
    const roles = attrRole ? [attrRole.toLowerCase()] : id ? (refinedRoles.get(id) ?? []) : [];
    const isCreator = arr(md.creator).includes(c as never);
    if (roles.includes('nrt')) narrators.push(name);
    else if (roles.includes('aut') || (isCreator && roles.length === 0)) authors.push(name);
  }
  const identifiers: Record<string, string> = {};
  for (const idn of arr<XNode | string>(md.identifier)) {
    const v = text(idn);
    if (!v) continue;
    const scheme = (
      typeof idn === 'object' ? ((idn['@_scheme'] as string) ?? '') : ''
    ).toLowerCase();
    const digits = v.replace(/^urn:isbn:/i, '').replace(/[-\s]/g, '');
    if (scheme === 'isbn' || /^urn:isbn:/i.test(v) || /^(97[89])?\d{9}[\dX]$/i.test(digits))
      identifiers.isbn = digits;
    else if (/^urn:uuid:/i.test(v)) identifiers.uuid = v.slice(9);
    else if (/gutenberg\.org/i.test(v) || /^\d+$/.test(v)) identifiers.gutenberg ??= v;
    else if (scheme) identifiers[scheme] = v;
    else identifiers.other ??= v;
  }
  const dateStr = text(arr(md.date)[0]);
  const year = publicationYear(dateStr);
  let series: BookMeta['series'];
  const calSeries = metas.find((m) => m['@_name'] === 'calibre:series');
  if (calSeries && typeof calSeries['@_content'] === 'string') {
    const idxMeta = metas.find((m) => m['@_name'] === 'calibre:series_index');
    series = { name: calSeries['@_content'] as string };
    const idx = Number(idxMeta?.['@_content']);
    if (Number.isFinite(idx)) series.index = idx;
  } else {
    const coll = metas.find((m) => m['@_property'] === 'belongs-to-collection');
    if (coll && text(coll)) {
      series = { name: text(coll)! };
      const id = coll['@_id'] as string | undefined;
      const pos = id ? Number(refines.get(id)?.['group-position']) : NaN;
      if (Number.isFinite(pos)) series.index = pos;
    }
  }
  const desc = clip(text(arr(md.description)[0]) ?? '', LONGEST.description);
  const meta: BookMeta = {
    authors,
    narrators,
    identifiers,
    tags: arr<XNode | string>(md.subject)
      .map((s) => text(s))
      .filter((s): s is string => !!s)
      .slice(0, 20),
  };
  const title = text(arr(md.title)[0]);
  if (title) meta.title = title.replace(/\s+/g, ' ');
  if (year) meta.year = year;
  if (desc) meta.description = stripHtml(desc);
  const lang = text(arr(md.language)[0]);
  if (lang) meta.language = lang;
  if (series) meta.series = series;
  return { meta, doc };
}

function resolveHref(baseFile: string, href: string): string {
  const [p, frag] = href.split('#');
  let decoded = p ?? '';
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    /* keep */
  }
  const full = decoded
    ? path.posix.normalize(path.posix.join(path.posix.dirname(baseFile), decoded))
    : baseFile;
  return frag ? `${full}#${frag}` : full;
}

const BLOCK = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'blockquote',
  'pre',
  'dd',
  'dt',
  'td',
  'th',
  'figcaption',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'aside',
  'tr',
  'br',
  'hr',
  'table',
  'ul',
  'ol',
  'dl',
  'body',
  'caption',
]);
const SKIP = new Set(['script', 'style', 'head', 'title', 'svg', 'math']);

/** Paragraphs of one XHTML document plus what reading them aloud needs to know. */
export interface ParagraphsDetail {
  paras: string[];
  headings: string[];
  /** epub:type tokens on <body> and its top-level <section>/<article> elements */
  types: string[];
  /** paragraph indexes of h1–h6 */
  headingParas: Set<number>;
  /** paragraph index → [start, end) offsets (in the paragraph text) of footnote reference markers */
  noterefs: Map<number, [number, number][]>;
  /** paragraphs inside footnotes or Project Gutenberg boilerplate */
  skipParas: Set<number>;
  /** paragraphs inside tables */
  tableParas: Set<number>;
  /** images with a description, and the index of the paragraph they come before */
  images: { para: number; alt: string }[];
}

const NOTE_TYPES = ['footnote', 'endnote', 'rearnote', 'note'];

/** Normalize whitespace like `s.replace(/\s+/g, ' ').trim()`, keeping a raw → normalized offset map. */
function normalizeWithMap(raw: string): { text: string; at: (rawIndex: number) => number } {
  const out: string[] = [];
  const map = new Int32Array(raw.length + 1);
  let inWs = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (/\s/.test(c)) {
      if (!inWs) {
        out.push(' ');
        inWs = true;
      }
      map[i] = out.length - 1;
    } else {
      inWs = false;
      map[i] = out.length;
      out.push(c);
    }
  }
  map[raw.length] = out.length;
  const collapsed = out.join('');
  const lead = collapsed.startsWith(' ') ? 1 : 0;
  const trail = collapsed.length > lead && collapsed.endsWith(' ') ? 1 : 0;
  const text = collapsed.slice(lead, collapsed.length - trail);
  return {
    text,
    at: (i) =>
      Math.max(0, Math.min(text.length, map[Math.max(0, Math.min(raw.length, i))]! - lead)),
  };
}

/** Split an XHTML document into paragraphs (runs of text between block boundaries), with structure. */
export function extractParagraphsDetail(
  html: string,
  onId?: (id: string, paraIndex: number) => void,
): ParagraphsDetail {
  const paras: string[] = [];
  const headings: string[] = [];
  const types: string[] = [];
  const headingParas = new Set<number>();
  const noterefs = new Map<number, [number, number][]>();
  const skipParas = new Set<number>();
  const tableParas = new Set<number>();
  const images: { para: number; alt: string }[] = [];
  let buf = '';
  let bufRefs: [number, number][] = [];
  let bufHeading = false;
  let bufSkip = false;
  let skip = 0;
  let inHeading = 0;
  let inHgroup = 0;
  let inTable = 0;
  let headingBuf = '';
  let sectionDepth = 0;
  let inBody = false;
  // stack of open elements that matter: noteref (start offset in buf) and skipped regions
  const stack: { name: string; noteref?: number; skips?: boolean; section?: boolean }[] = [];
  let skipRegion = 0;
  const flush = () => {
    const { text, at } = normalizeWithMap(buf);
    if (text) {
      const idx = paras.length;
      paras.push(text);
      if (bufHeading) headingParas.add(idx);
      if (bufSkip) skipParas.add(idx);
      if (inTable) tableParas.add(idx);
      const refs = bufRefs
        .map(([a, b]) => [at(a), at(b)] as [number, number])
        .filter(([a, b]) => b > a);
      if (refs.length) noterefs.set(idx, refs);
    }
    buf = '';
    bufRefs = [];
    bufHeading = inHeading > 0 || inHgroup > 0;
    bufSkip = false;
  };
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        const n = name.toLowerCase().replace(/^.*:/, '');
        if (SKIP.has(n)) skip++;
        if (BLOCK.has(n)) flush();
        if (n === 'table') inTable++;
        const alt = n === 'img' ? (attrs.alt ?? '').replace(/\s+/g, ' ').trim() : '';
        if (alt) images.push({ para: paras.length, alt });
        if (/^h[1-6]$/.test(n)) {
          inHeading++;
          headingBuf = '';
          bufHeading = true;
        }
        if (n === 'hgroup') {
          inHgroup++;
          bufHeading = true;
        }
        if (attrs.id && onId) onId(attrs.id, paras.length);
        const etype = (attrs['epub:type'] ?? '').toLowerCase().split(/\s+/).filter(Boolean);
        const entry: { name: string; noteref?: number; skips?: boolean; section?: boolean } = {
          name: n,
        };
        if (n === 'body') {
          inBody = true;
          types.push(...etype);
        }
        if (n === 'section' || n === 'article' || n === 'nav') {
          if (inBody && sectionDepth === 0) types.push(...etype);
          sectionDepth++;
          entry.section = true;
        }
        if (etype.includes('noteref')) entry.noteref = buf.length;
        const cls = (attrs.class ?? '').toLowerCase();
        const id = (attrs.id ?? '').toLowerCase();
        if (
          etype.some((t) => NOTE_TYPES.includes(t)) ||
          id === 'pg-header' ||
          id === 'pg-footer' ||
          /\bpg-boilerplate\b/.test(cls)
        ) {
          entry.skips = true;
          skipRegion++;
        }
        stack.push(entry);
      },
      ontext(t) {
        if (skip) return;
        buf += t;
        if (skipRegion > 0 && t.trim()) bufSkip = true;
        if (inHeading) headingBuf += t;
      },
      onclosetag(name) {
        const n = name.toLowerCase().replace(/^.*:/, '');
        if (SKIP.has(n)) skip = Math.max(0, skip - 1);
        // pop to the matching element (tolerates sloppy markup)
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i]!.name !== n) continue;
          const [e] = stack.splice(i, 1);
          if (e!.noteref !== undefined && buf.length > e!.noteref)
            bufRefs.push([e!.noteref, buf.length]);
          if (e!.skips) skipRegion = Math.max(0, skipRegion - 1);
          if (e!.section) sectionDepth = Math.max(0, sectionDepth - 1);
          break;
        }
        if (n === 'hgroup') inHgroup = Math.max(0, inHgroup - 1);
        if (/^h[1-6]$/.test(n) && inHeading) {
          inHeading--;
          const h = headingBuf.replace(/\s+/g, ' ').trim();
          if (h) headings.push(h);
        }
        if (BLOCK.has(n)) flush();
        if (n === 'table') inTable = Math.max(0, inTable - 1);
      },
    },
    { decodeEntities: true, xmlMode: false, lowerCaseTags: true },
  );
  parser.write(html);
  parser.end();
  flush();
  return {
    paras,
    headings,
    types: [...new Set(types)],
    headingParas,
    noterefs,
    skipParas,
    tableParas,
    images,
  };
}

/** Split an XHTML document into paragraphs (runs of text between block boundaries). */
export function extractParagraphs(
  html: string,
  onId?: (id: string, paraIndex: number) => void,
): { paras: string[]; headings: string[] } {
  const d = extractParagraphsDetail(html, onId);
  return { paras: d.paras, headings: d.headings };
}

function parseNav(
  navXml: string,
  navPath: string,
): { label: string; href: string; level: number }[] {
  // Find <nav epub:type="toc"> and walk nested <ol><li><a>.
  const out: { label: string; href: string; level: number }[] = [];
  let inToc = false;
  let navDepth = 0;
  let olDepth = 0;
  let aHref: string | null = null;
  let aText = '';
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (name === 'nav') {
          if (inToc) navDepth++;
          else if (
            (attrs['epub:type'] ?? attrs.type ?? attrs.role ?? '').includes('toc') ||
            (attrs.id ?? '').toLowerCase() === 'toc'
          ) {
            inToc = true;
            navDepth = 1;
          }
        }
        if (!inToc) return;
        if (name === 'ol') olDepth++;
        if (name === 'a') {
          aHref = attrs.href ?? '';
          aText = '';
        }
      },
      ontext(t) {
        if (!inToc) return;
        if (aHref !== null) aText += t;
      },
      onclosetag(name) {
        if (!inToc) return;
        if (name === 'a' && aHref !== null) {
          const label = aText.replace(/\s+/g, ' ').trim();
          if (label && aHref)
            out.push({ label, href: resolveHref(navPath, aHref), level: Math.max(0, olDepth - 1) });
          aHref = null;
        }
        if (name === 'ol') olDepth--;
        if (name === 'nav') {
          navDepth--;
          if (navDepth <= 0) inToc = false;
        }
      },
    },
    { decodeEntities: true, xmlMode: false },
  );
  parser.write(navXml);
  parser.end();
  return out;
}

function parseNcx(
  ncxXml: string,
  ncxPath: string,
): { label: string; href: string; level: number }[] {
  const doc = xml.parse(ncxXml) as XNode;
  const out: { label: string; href: string; level: number }[] = [];
  const walk = (points: XNode[], level: number) => {
    for (const p of points) {
      const label = text((p.navLabel as XNode | undefined)?.text);
      const src = (p.content as XNode | undefined)?.['@_src'];
      if (label && typeof src === 'string')
        out.push({ label: label.replace(/\s+/g, ' '), href: resolveHref(ncxPath, src), level });
      walk(arr<XNode>(p.navPoint), level + 1);
    }
  };
  walk(arr<XNode>(((doc.ncx as XNode | undefined)?.navMap as XNode | undefined)?.navPoint), 0);
  return out;
}

/** The package document: found through META-INF/container.xml. `get` reads a file of the book by its href. */
function openEpub(zip: Zip) {
  const nameOf = (p: string) => (zip.has(p) ? p : decodeURIComponent(p));
  const get = (p: string) => zip.read(nameOf(p));
  const has = (p: string) => zip.has(nameOf(p));
  const container = get('META-INF/container.xml');
  if (!container) throw new Error('Not an EPUB (no META-INF/container.xml)');
  const cdoc = xml.parse(utf8(container)) as XNode;
  const rootfile = arr<XNode>(((cdoc.container as XNode)?.rootfiles as XNode)?.rootfile)[0];
  const opfPath = rootfile?.['@_full-path'] as string | undefined;
  const opf = opfPath && get(opfPath);
  if (!opfPath || !opf) throw new Error('EPUB package document not found');
  return { get, has, opfPath, ...parseOpfMetadata(utf8(opf)) };
}

const decoder = new TextDecoder();
/** (Drops a byte order mark, which toString would keep.) */
const utf8 = (b: Buffer) => decoder.decode(b);

function withZip<T>(file: string, limits: ZipLimits | undefined, use: (zip: Zip) => T): T {
  const zip = new Zip(file, limits);
  try {
    return use(zip);
  } finally {
    zip.close();
  }
}

/** Read an EPUB file. Call it through parse.ts, which does this in a process of its own. */
export function parseEpub(file: string, limits?: ZipLimits): EpubResult {
  return withZip(file, limits, readEpub);
}

function readEpub(zip: Zip): EpubResult {
  const { get, has, opfPath, meta, doc } = openEpub(zip);
  const pkg = doc.package as XNode;
  const manifest = new Map<string, { href: string; type: string; props: string }>();
  for (const it of arr<XNode>((pkg.manifest as XNode | undefined)?.item)) {
    const id = it['@_id'] as string;
    const href = it['@_href'] as string;
    if (!id || !href) continue;
    manifest.set(id, {
      href: resolveHref(opfPath, href),
      type: (it['@_media-type'] as string) ?? '',
      props: (it['@_properties'] as string) ?? '',
    });
  }
  const spineNode = (pkg.spine ?? {}) as XNode;
  const spineHrefs = arr<XNode>(spineNode.itemref)
    .map((r) => manifest.get(r['@_idref'] as string))
    .filter(
      (m): m is { href: string; type: string; props: string } => !!m && /html|xml/.test(m.type),
    );

  // TOC
  let toc: EpubResult['toc'] = [];
  const nav = [...manifest.values()].find((m) => m.props.split(/\s+/).includes('nav'));
  if (nav && has(nav.href)) {
    try {
      toc = parseNav(utf8(get(nav.href)!), nav.href);
    } catch {
      toc = [];
    }
  }
  if (!toc.length) {
    const ncxId = spineNode['@_toc'] as string | undefined;
    const ncx =
      (ncxId && manifest.get(ncxId)) ||
      [...manifest.values()].find((m) => m.type === 'application/x-dtbncx+xml');
    if (ncx && has(ncx.href)) {
      try {
        toc = parseNcx(utf8(get(ncx.href)!), ncx.href);
      } catch {
        toc = [];
      }
    }
  }

  // Cover
  let cover: EpubResult['cover'];
  const metas = arr<XNode>((pkg.metadata as XNode | undefined)?.meta);
  const coverId = metas.find((m) => m['@_name'] === 'cover')?.['@_content'] as string | undefined;
  const coverItem =
    [...manifest.values()].find((m) => m.props.split(/\s+/).includes('cover-image')) ??
    (coverId ? manifest.get(coverId) : undefined) ??
    [...manifest.values()].find((m) => m.type.startsWith('image/') && /cover/i.test(m.href));
  if (coverItem && coverItem.type.startsWith('image/')) {
    try {
      const data = get(coverItem.href);
      if (data) cover = { data, ext: path.extname(coverItem.href).slice(1).toLowerCase() || 'jpg' };
    } catch {
      /* A book opens fine without its cover. */
    }
  }

  // Text
  const segments: EpubSegment[] = [];
  const spine: EpubResult['spine'] = [];
  const tocByDoc = new Map<string, { frag?: string; label: string }[]>();
  for (const t of toc) {
    const [doc, frag] = t.href.split('#');
    const list = tocByDoc.get(doc!) ?? [];
    list.push(frag ? { frag, label: t.label } : { label: t.label });
    tocByDoc.set(doc!, list);
  }
  let carried = '';
  spineHrefs.forEach((item, spineIndex) => {
    const data = get(item.href);
    const entries = tocByDoc.get(item.href) ?? [];
    const whole = entries.find((e) => !e.frag);
    const fragLabels = new Map(entries.filter((e) => e.frag).map((e) => [e.frag!, e.label]));
    const switches: { at: number; label: string }[] = [];
    let paras: string[] = [];
    let headings: string[] = [];
    if (data) {
      const res = extractParagraphs(utf8(data), (id, at) => {
        const l = fragLabels.get(id);
        if (l) switches.push({ at, label: l });
      });
      paras = res.paras;
      headings = res.headings;
    }
    let label =
      whole?.label ??
      (switches[0] && switches[0].at === 0
        ? switches[0].label
        : carried || headings[0] || `Section ${spineIndex + 1}`);
    const firstLabel = label;
    let chars = 0;
    let si = 0;
    paras.forEach((p, i) => {
      while (si < switches.length && switches[si]!.at <= i) {
        label = switches[si]!.label;
        si++;
      }
      chars += p.length;
      segments.push({
        spineIndex,
        spineHref: item.href,
        para: i,
        chapterLabel: label,
        text: p.slice(0, 20_000),
      });
    });
    carried = label;
    spine.push({ href: item.href, chars, label: firstLabel });
  });

  return { meta, toc, spine, segments, ...(cover ? { cover } : {}) };
}

/** Per spine document: epub:type, headings, footnote markers and skipped paragraphs (for reading aloud). Call it through parse.ts too. */
export function epubStructure(file: string, limits?: ZipLimits): Map<string, ParagraphsDetail> {
  return withZip(file, limits, readStructure);
}

function readStructure(zip: Zip): Map<string, ParagraphsDetail> {
  const { get, opfPath, doc } = openEpub(zip);
  const pkg = doc.package as XNode;
  const manifest = new Map<string, { href: string; type: string }>();
  for (const it of arr<XNode>((pkg.manifest as XNode | undefined)?.item)) {
    const id = it['@_id'] as string;
    const href = it['@_href'] as string;
    if (id && href)
      manifest.set(id, {
        href: resolveHref(opfPath, href),
        type: (it['@_media-type'] as string) ?? '',
      });
  }
  const out = new Map<string, ParagraphsDetail>();
  for (const r of arr<XNode>(((pkg.spine ?? {}) as XNode).itemref)) {
    const m = manifest.get(r['@_idref'] as string);
    if (!m || !/html|xml/.test(m.type) || out.has(m.href)) continue;
    const data = get(m.href);
    if (data) out.set(m.href, extractParagraphsDetail(utf8(data)));
  }
  return out;
}
