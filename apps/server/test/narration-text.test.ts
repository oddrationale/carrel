import { describe, expect, it } from 'vite-plus/test';
import {
  buildScript,
  ceilingFor,
  chapterSpans,
  chunkChapter,
  locateWords,
  paragraphSpanForChunk,
  phraseRanges,
  phraseSpansForChunk,
  rewriteHeading,
  speakable,
  splitLong,
  type DocStructure,
  type ScriptChapter,
  type WordTiming,
} from '../src/lib/narration-text.js';
import { extractParagraphs, extractParagraphsDetail } from '../src/worker/epub.js';

/** Word timings as a provider would return them: whitespace tokens, evenly spaced. */
function fakeWords(text: string, msPerWord = 300): WordTiming[] {
  return (text.match(/\S+/g) ?? []).map((w, i) => ({
    text: w,
    start: (i * msPerWord) / 1000,
    end: ((i + 1) * msPerWord - 50) / 1000,
  }));
}

const chapter = (paras: string[]): ScriptChapter => ({
  title: 'Chapter 1',
  spineIndex: 0,
  paras: paras.map((t, i) => ({ href: 'OEBPS/c1.xhtml', para: i, text: t, speak: t })),
});

describe('ceiling', () => {
  it('is the estimate plus 10%, rounded up to whole dollars', () => {
    expect(ceilingFor(5.8)).toBe(7);
    expect(ceilingFor(58)).toBe(64);
    expect(ceilingFor(10)).toBe(11); // not 12 from 11.000000000000002
    expect(ceilingFor(20)).toBe(22);
    expect(ceilingFor(0.3)).toBe(1);
    expect(ceilingFor(0)).toBe(1);
    expect(ceilingFor(9.0909)).toBe(10); // 9.99999
    expect(ceilingFor(9.1)).toBe(11);
  });
});

describe('chunking', () => {
  const paras = Array.from(
    { length: 10 },
    (_, i) => `Paragraph ${i} ${'word '.repeat(40).trim()}.`,
  );

  it('packs whole paragraphs up to the limit (ElevenLabs)', () => {
    const ch = chapter(paras);
    const chunks = chunkChapter(ch, 700, 'phrase');
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(700);
    // every paragraph appears once, in order, separated by blank lines
    expect(chunks.flatMap((c) => c.pieces.map((p) => p.pi))).toEqual(paras.map((_, i) => i));
    expect(chunks.map((c) => c.text).join('\n\n')).toBe(paras.join('\n\n'));
    for (const c of chunks)
      c.pieces.forEach((p, k) =>
        expect(c.text.slice(c.offsets[k]!, c.offsets[k]! + (p.to - p.from))).toBe(
          ch.paras[p.pi]!.speak.slice(p.from, p.to),
        ),
      );
  });

  it('sends one paragraph per request (Microsoft)', () => {
    const chunks = chunkChapter(chapter(paras), 3000, 'paragraph');
    expect(chunks.map((c) => c.text)).toEqual(paras);
  });

  it('splits a paragraph longer than the limit at sentence ends', () => {
    const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const pieces = splitLong(long, 200);
    expect(pieces.length).toBeGreaterThan(1);
    for (const [a, b] of pieces) {
      expect(b - a).toBeLessThanOrEqual(200);
      expect(long.slice(a, b)).toMatch(
        /^Sentence number \d+ is here\.( Sentence number \d+ is here\.)*$/,
      );
    }
    const chunks = chunkChapter(chapter([long]), 200, 'phrase');
    expect(chunks.every((c) => c.text.length <= 200)).toBe(true);
  });
});

describe('phrases from word timings', () => {
  it('splits sentences, and long sentences at commas and semicolons', () => {
    const t =
      'Alice was beginning to get very tired. So she was considering in her own mind, as well as she could, for the hot day made her feel very sleepy and stupid; whether the pleasure of making a daisy-chain would be worth the trouble.';
    const r = phraseRanges(t).map(([a, b]) => t.slice(a, b));
    expect(r[0]).toBe('Alice was beginning to get very tired.');
    expect(r.length).toBeGreaterThan(3);
    expect(r.join(' ')).toBe(t);
    for (const p of r.slice(1)) expect((p.match(/\S+/g) ?? []).length).toBeLessThanOrEqual(14);
  });

  it('locates provider words in the request text', () => {
    const text = 'Hi there.\n\n“Oh,” said Alice.';
    const words = fakeWords(text);
    expect(locateWords(text, words).map(([a, b]) => text.slice(a, b))).toEqual([
      'Hi',
      'there.',
      '“Oh,”',
      'said',
      'Alice.',
    ]);
    // a token the provider normalized still advances in order
    const odd = [
      { text: 'Hi', start: 0, end: 0.1 },
      { text: 'THERE', start: 0.2, end: 0.3 },
      { text: '“Oh,”', start: 0.4, end: 0.5 },
    ];
    expect(locateWords(text, odd).map(([a, b]) => text.slice(a, b))).toEqual([
      'Hi',
      'there.',
      '“Oh,”',
    ]);
  });

  it('builds monotonic phrase spans with char offsets into each paragraph', () => {
    const ch = chapter([
      'Down the Rabbit-Hole',
      'Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do: once or twice she had peeped into the book her sister was reading.',
      'So she was considering.',
    ]);
    const [chunk] = chunkChapter(ch, 4000, 'phrase');
    const words = fakeWords(chunk!.text);
    const clipMs = words.length * 300;
    const spans = phraseSpansForChunk(ch, chunk!, words, clipMs);
    expect(spans.map((s) => s.para)).toEqual([0, 1, 1, 1, 2]);
    for (const s of spans) {
      const text = ch.paras[s.para]!.text;
      expect(s.start).toBeGreaterThanOrEqual(0);
      expect(s.end).toBeLessThanOrEqual(text.length);
      expect(s.end!).toBeGreaterThan(s.start!);
      expect(s.endMs).toBeGreaterThanOrEqual(s.startMs);
    }
    for (let i = 1; i < spans.length; i++)
      expect(spans[i]!.startMs).toBeGreaterThanOrEqual(spans[i - 1]!.endMs);
    expect(ch.paras[1]!.text.slice(spans[1]!.start, spans[1]!.end)).toBe(
      'Alice was beginning to get very tired of sitting by her sister on the bank,',
    );
    // first word of paragraph 1 starts after the 3 words of the heading
    expect(spans[1]!.startMs).toBe(3 * 300);
  });

  it('maps spans back to the displayed text when footnote markers are not read', () => {
    const text = 'She ran down the bank.1 Then she stopped.';
    const { speak, map } = speakable(text, [[22, 23]]);
    expect(speak).toBe('She ran down the bank. Then she stopped.');
    const ch: ScriptChapter = {
      title: 'c',
      spineIndex: 0,
      paras: [{ href: 'a.xhtml', para: 0, text, speak, map: map! }],
    };
    const [chunk] = chunkChapter(ch, 4000, 'phrase');
    const spans = phraseSpansForChunk(ch, chunk!, fakeWords(speak), 3000);
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual([
      'She ran down the bank.1',
      'Then she stopped.',
    ]);
  });
});

describe('paragraph spans from clip durations', () => {
  it('lays paragraphs out back to back with the pauses between them', () => {
    const ch = chapter(['One.', 'Two two.', 'Three three three.']);
    const chunks = chunkChapter(ch, 3000, 'paragraph');
    const durations = [1200, 2000, 3100];
    const clips = chunks.map((c, i) => ({
      durationMs: durations[i]!,
      spans: paragraphSpanForChunk(ch, c, durations[i]!),
    }));
    const { spans, durationMs } = chapterSpans(clips, 300, 'paragraph');
    expect(spans.map((s) => [s.para, s.startMs, s.endMs])).toEqual([
      [0, 0, 1500], // stretched over the pause to the next start
      [1, 1500, 3800],
      [2, 3800, 6900],
    ]);
    expect(durationMs).toBe(1200 + 2000 + 3100 + 3 * 300);
    expect(spans.every((s) => s.start === undefined && s.end === undefined)).toBe(true);
  });

  it('merges the parts of a long paragraph into one span', () => {
    const ch = chapter(['A. '.repeat(50).trim(), 'B.']);
    const chunks = chunkChapter(ch, 40, 'paragraph');
    expect(chunks.length).toBeGreaterThan(2);
    const clips = chunks.map((c) => ({
      durationMs: 500,
      spans: paragraphSpanForChunk(ch, c, 500),
    }));
    const { spans } = chapterSpans(clips, 100, 'paragraph');
    expect(spans.map((s) => s.para)).toEqual([0, 1]);
    expect(spans[1]!.startMs).toBe((chunks.length - 1) * 600);
  });
});

describe('script', () => {
  const html = `<html xmlns:epub="http://www.idpf.org/2007/ops"><body epub:type="bodymatter"><section epub:type="chapter">
    <hgroup><h2 epub:type="ordinal z3998:roman">IV</h2><p epub:type="title">The Rabbit Sends in a Little Bill</p></hgroup>
    <p>It was the White Rabbit, trotting slowly back again.<a href="endnotes.xhtml#note-1" id="noteref-1" epub:type="noteref">1</a> She heard it.</p>
    <aside epub:type="footnote"><p>A footnote.</p></aside>
    <p>* * *</p>
    </section></body></html>`;

  it('extracts the same paragraphs as search indexing, plus structure', () => {
    const d = extractParagraphsDetail(html);
    expect(d.paras).toEqual(extractParagraphs(html).paras);
    expect(d.types).toEqual(['bodymatter', 'chapter']);
    expect([...d.headingParas]).toEqual([0, 1]);
    expect(d.noterefs.get(2)).toEqual([[52, 53]]);
    expect(d.paras[2]!.slice(52, 53)).toBe('1');
    expect([...d.skipParas]).toEqual([3]);
  });

  it('skips front/back matter, footnotes and markers, and reads roman headings as numbers', () => {
    const d = extractParagraphsDetail(html);
    const front = extractParagraphsDetail(
      '<body epub:type="frontmatter"><section epub:type="titlepage"><h1>Alice</h1></section></body>',
    );
    const notes = extractParagraphsDetail(
      '<body epub:type="backmatter"><section epub:type="endnotes"><ol><li><p>Note one.</p></li></ol></section></body>',
    );
    const structure = new Map<string, DocStructure>([
      ['title.xhtml', front],
      ['c4.xhtml', d],
      ['endnotes.xhtml', notes],
    ]);
    const segs = [
      ...front.paras.map((t, i) => ({
        spineIndex: 0,
        spineHref: 'title.xhtml',
        para: i,
        chapterLabel: 'Title',
        text: t,
      })),
      ...d.paras.map((t, i) => ({
        spineIndex: 1,
        spineHref: 'c4.xhtml',
        para: i,
        chapterLabel: 'IV',
        text: t,
      })),
      ...notes.paras.map((t, i) => ({
        spineIndex: 2,
        spineHref: 'endnotes.xhtml',
        para: i,
        chapterLabel: 'Endnotes',
        text: t,
      })),
    ];
    const script = buildScript(segs, structure);
    expect(script.chapters).toHaveLength(1);
    const ps = script.chapters[0]!.paras;
    expect(ps.map((p) => p.speak)).toEqual([
      'Chapter 4.',
      'The Rabbit Sends in a Little Bill.',
      'It was the White Rabbit, trotting slowly back again. She heard it.',
    ]);
    expect(ps.map((p) => p.para)).toEqual([0, 1, 2]);
    expect(script.characters).toBe(ps.reduce((n, p) => n + p.speak.length, 0));
  });

  it('rewrites chapter headings with roman numerals', () => {
    expect(rewriteHeading('XII')).toBe('Chapter 12.');
    expect(rewriteHeading('CHAPTER IV. The Sea')).toBe('Chapter 4. The Sea.');
    expect(rewriteHeading('Down the Rabbit-Hole')).toBeNull();
  });
});
