/**
 * A small Markdown parser for summaries and notes. It returns plain data (no HTML), so the web and
 * Android apps render it with their own components and nothing in the text can run as markup.
 *
 * Supports headings, paragraphs, bullet and numbered lists (nested by indentation), block quotes,
 * fenced code, horizontal rules, and inline strong, emphasis, code and links (http, https, mailto).
 */

export type MdInline =
  | { t: 'text'; v: string }
  | { t: 'strong'; c: MdInline[] }
  | { t: 'em'; c: MdInline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; href: string; c: MdInline[] }
  | { t: 'br' };

export type MdBlock =
  | { t: 'h'; level: number; c: MdInline[] }
  | { t: 'p'; c: MdInline[] }
  | { t: 'list'; ordered: boolean; start: number; items: MdBlock[][] }
  | { t: 'quote'; c: MdBlock[] }
  | { t: 'code'; v: string }
  | { t: 'hr' };

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const HR = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const QUOTE = /^\s{0,3}>\s?/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

const isBlank = (l: string) => !l.trim();

function startsBlock(line: string): boolean {
  return (
    FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line) || ITEM.test(line)
  );
}

export function parseMarkdown(src: string): MdBlock[] {
  return parseBlocks(src.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'), 0);
}

function parseBlocks(lines: string[], depth: number): MdBlock[] {
  const out: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(mark)) body.push(lines[i++]!);
      i++; // closing fence
      out.push({ t: 'code', v: body.join('\n') });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      out.push({ t: 'h', level: h[1]!.length, c: parseInline(h[2] ?? '') });
      i++;
      continue;
    }
    if (HR.test(line)) {
      out.push({ t: 'hr' });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && !isBlank(lines[i]!) && (QUOTE.test(lines[i]!) || body.length)) {
        if (!QUOTE.test(lines[i]!) && startsBlock(lines[i]!)) break;
        body.push(lines[i]!.replace(QUOTE, ''));
        i++;
      }
      out.push({ t: 'quote', c: depth < 8 ? parseBlocks(body, depth + 1) : [] });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const indent = item[1]!.length;
      const ordered = /\d/.test(item[2]!);
      const start = ordered ? parseInt(item[2]!, 10) : 1;
      const items: string[][] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const m = ITEM.exec(l);
        if (m && m[1]!.length === indent && /\d/.test(m[2]!) === ordered) {
          items.push([m[3]!]);
          i++;
          continue;
        }
        if (isBlank(l)) {
          // A blank line ends the list unless the next line continues it (indented or another item).
          const next = lines[i + 1];
          const nm = next !== undefined ? ITEM.exec(next) : null;
          const cont =
            next !== undefined &&
            !isBlank(next) &&
            ((nm && nm[1]!.length >= indent) || next.search(/\S/) > indent);
          if (!cont) break;
          items[items.length - 1]!.push('');
          i++;
          continue;
        }
        const lead = l.search(/\S/);
        if (m && m[1]!.length < indent) break;
        if (m && m[1]!.length === indent) break; // other list type
        if (lead > indent || (!startsBlock(l) && items.length)) {
          items[items.length - 1]!.push(l.slice(Math.min(lead, indent + 2)));
          i++;
          continue;
        }
        break;
      }
      out.push({
        t: 'list',
        ordered,
        start,
        items: items.map((it) => (depth < 8 ? parseBlocks(it, depth + 1) : [])),
      });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && !isBlank(lines[i]!) && (!para.length || !startsBlock(lines[i]!))) {
      para.push(lines[i]!);
      i++;
    }
    out.push({ t: 'p', c: parseParagraph(para) });
  }
  return out;
}

function parseParagraph(lines: string[]): MdInline[] {
  const out: MdInline[] = [];
  lines.forEach((l, k) => {
    const hard = / {2,}$/.test(l) || l.endsWith('\\');
    out.push(...parseInline(l.trim().replace(/\\$/, '')));
    if (k < lines.length - 1) out.push(hard ? { t: 'br' } : { t: 'text', v: ' ' });
  });
  return mergeText(out);
}

// `cite:` links are the librarian’s citations: the apps show them as chips, never as web links.
const SAFE_URL = /^(https?:\/\/|mailto:|cite:)/i;

export function parseInline(src: string): MdInline[] {
  const out: MdInline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ t: 'text', v: buf });
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\' && i + 1 < src.length && /[\\`*_[\]()#+\-.!>~]/.test(src[i + 1]!)) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i) {
        flush();
        out.push({ t: 'code', v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      const m = /^\[([^\]]*)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))+)>?(?:\s+"[^"]*")?\s*\)/.exec(
        src.slice(i),
      );
      if (m) {
        flush();
        const children = parseInline(m[1]!);
        if (SAFE_URL.test(m[2]!)) out.push({ t: 'link', href: m[2]!, c: children });
        else out.push(...children);
        i += m[0].length;
        continue;
      }
    }
    if ((ch === '*' || ch === '_') && src[i + 1] === ch) {
      const end = src.indexOf(ch + ch, i + 2);
      if (end > i + 2) {
        flush();
        out.push({ t: 'strong', c: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      // Emphasis needs a non-space after the opener; `_` inside words (snake_case) stays text.
      const prev = src[i - 1];
      const wordy = ch === '_' && prev !== undefined && /\w/.test(prev);
      const end = findEmEnd(src, i + 1, ch);
      if (!wordy && end > i + 1 && !/\s/.test(src[i + 1]!)) {
        flush();
        out.push({ t: 'em', c: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  flush();
  return mergeText(out);
}

function findEmEnd(src: string, from: number, ch: string): number {
  for (let j = from; j < src.length; j++) {
    if (src[j] === '\\') {
      j++;
      continue;
    }
    if (src[j] === ch && src[j + 1] !== ch && src[j - 1] !== ch && !/\s/.test(src[j - 1]!)) {
      if (ch === '_' && src[j + 1] !== undefined && /\w/.test(src[j + 1]!)) continue;
      return j;
    }
  }
  return -1;
}

function mergeText(parts: MdInline[]): MdInline[] {
  const out: MdInline[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (p.t === 'text' && last?.t === 'text') last.v += p.v;
    else out.push(p);
  }
  return out;
}

/** Plain text of inline content (for accessibility labels and previews). */
export function inlineText(c: MdInline[]): string {
  return c
    .map((x) => (x.t === 'text' || x.t === 'code' ? x.v : x.t === 'br' ? '\n' : inlineText(x.c)))
    .join('');
}
