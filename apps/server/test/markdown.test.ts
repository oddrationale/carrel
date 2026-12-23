/** The shared Markdown parser (summaries and notes) and the edition and provenance labels. */
import { describe, expect, it } from 'vite-plus/test';
import {
  derivedKindLabel,
  editionName,
  inlineText,
  isReadableDerived,
  parseMarkdown,
  provenanceLine,
  splitEditions,
} from '@carrel/shared';

describe('parseMarkdown', () => {
  it('parses headings, paragraphs, emphasis, code and safe links', () => {
    const md = [
      '# Persuasion',
      '',
      'Anne meets **Captain Wentworth** _again_ in `Bath`.',
      'Same paragraph, [a link](https://example.com) and [a bad one](javascript:alert(1)).',
      '',
      '---',
      '## Chapter 2 ##',
    ].join('\n');
    expect(parseMarkdown(md)).toEqual([
      { t: 'h', level: 1, c: [{ t: 'text', v: 'Persuasion' }] },
      {
        t: 'p',
        c: [
          { t: 'text', v: 'Anne meets ' },
          { t: 'strong', c: [{ t: 'text', v: 'Captain Wentworth' }] },
          { t: 'text', v: ' ' },
          { t: 'em', c: [{ t: 'text', v: 'again' }] },
          { t: 'text', v: ' in ' },
          { t: 'code', v: 'Bath' },
          { t: 'text', v: '. Same paragraph, ' },
          { t: 'link', href: 'https://example.com', c: [{ t: 'text', v: 'a link' }] },
          { t: 'text', v: ' and a bad one.' },
        ],
      },
      { t: 'hr' },
      { t: 'h', level: 2, c: [{ t: 'text', v: 'Chapter 2' }] },
    ]);
  });

  it('parses bullet and numbered lists, nested lists and quotes', () => {
    const md = [
      '- Anne Elliot',
      '- Sir Walter',
      '  - vain',
      '  - in debt',
      '',
      '3. third',
      '4. fourth',
      '',
      '> A quote',
      '> over two lines',
      '',
      '```',
      '**not bold**',
      '```',
    ].join('\n');
    const out = parseMarkdown(md);
    expect(out[0]).toEqual({
      t: 'list',
      ordered: false,
      start: 1,
      items: [
        [{ t: 'p', c: [{ t: 'text', v: 'Anne Elliot' }] }],
        [
          { t: 'p', c: [{ t: 'text', v: 'Sir Walter' }] },
          {
            t: 'list',
            ordered: false,
            start: 1,
            items: [
              [{ t: 'p', c: [{ t: 'text', v: 'vain' }] }],
              [{ t: 'p', c: [{ t: 'text', v: 'in debt' }] }],
            ],
          },
        ],
      ],
    });
    expect(out[1]).toMatchObject({ t: 'list', ordered: true, start: 3 });
    expect(out[2]).toEqual({
      t: 'quote',
      c: [{ t: 'p', c: [{ t: 'text', v: 'A quote over two lines' }] }],
    });
    expect(out[3]).toEqual({ t: 'code', v: '**not bold**' });
  });

  it('keeps underscores inside words and plain asterisks as text', () => {
    const p = parseMarkdown('snake_case_name and 2 * 3 * 4')[0]!;
    expect(p.t === 'p' && inlineText(p.c)).toBe('snake_case_name and 2 * 3 * 4');
    expect(parseMarkdown('')).toEqual([]);
  });
});

describe('labels', () => {
  const base = { kind: 'audiobook' as const, format: 'm4b', title: 'Persuasion', narrators: [] };
  it('names editions so two narrations can be told apart', () => {
    expect(editionName({ ...base, narrators: ['Juliet Stevenson'] })).toBe(
      'Read by Juliet Stevenson',
    );
    expect(
      editionName({ ...base, provenance: { madeBy: 'librarian', model: 'm', voiceName: 'Sarah' } }),
    ).toBe('AI narration · Sarah');
    expect(editionName({ ...base, narration: { voiceName: 'Harper' } })).toBe(
      'AI narration · Harper',
    );
    expect(editionName({ ...base, kind: 'ebook', format: 'epub' })).toBe('EPUB');
    expect(editionName(base)).toBe('Audiobook');
  });
  it('keeps the book apart from what was made from it', () => {
    const epub = { ...base, kind: 'ebook' as const, format: 'epub', extent: undefined };
    const full = { ...base, extent: 'full' as const };
    const podcast = { ...base, title: 'A podcast', extent: 'adaptation' as const };
    const chapter = { ...base, title: 'Chapter 1', extent: 'excerpt' as const };
    expect(splitEditions([podcast, epub, chapter, full])).toEqual({
      book: [epub, full],
      companions: [podcast, chapter],
    });
    // A book that only has an adaptation: that is the book.
    expect(splitEditions([podcast])).toEqual({ book: [podcast], companions: [] });
  });
  it('describes where things came from', () => {
    expect(provenanceLine({ madeBy: 'import' })).toBe('Imported');
    expect(provenanceLine({ madeBy: 'owner', service: 'Audible' })).toBe(
      'Added by you from Audible',
    );
    expect(provenanceLine({ madeBy: 'librarian', model: 'anthropic/claude' })).toBe(
      'Made by Carrel with anthropic/claude',
    );
    expect(derivedKindLabel('chapter_notes')).toBe('Chapter notes');
    expect(derivedKindLabel('character_list')).toBe('Character list');
    expect(isReadableDerived({ kind: 'summary', format: 'markdown' })).toBe(true);
    expect(isReadableDerived({ kind: 'transcript', format: 'json' })).toBe(false);
  });
});
