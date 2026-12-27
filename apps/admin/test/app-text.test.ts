import { describe, expect, it } from 'vite-plus/test';
import { textsIn } from '../src/app-text/find.ts';
import { problems, wrongWith } from '../src/app-text/rules.ts';

const texts = (source: string) => textsIn('apps/web/src/x.tsx', source).map((t) => t.text);
const wrong = (text: string) => wrongWith({ app: 'web', text });

describe('the texts people see', () => {
  it('are found in elements, attributes and strings, with … for what is filled in', () => {
    const found = texts(`
      const done = (n: number) => say(\`Deleted \${n} books.\`);
      export const X = () => (
        <p className="flex gap-2 text-body" title="Open trash">
          Your library is empty
        </p>
      );`);
    expect(found.sort()).toEqual(['Deleted … books.', 'Open trash', 'Your library is empty']);
  });

  it('take what is in bold as part of the sentence', () => {
    expect(texts('const x = <p>Sign in as <b>Sam</b> again</p>;')).toEqual([
      'Sign in as Sam again',
    ]);
    expect(texts('const x = <p><b>Files</b><span>Three books</span></p>;')).toEqual([
      'Files',
      'Three books',
    ]);
  });

  it('name no AI company', () => {
    expect(wrong('Anthropic receives it.')).toHaveLength(1);
    expect(wrong('Raise it in LangSmith.')).toHaveLength(1);
    expect(wrong('Add it to Claude or ChatGPT.')).toEqual([]);
  });

  it('are only the questions, in the tools for agents', () => {
    const source = `
      const a = { description: 'Call this tool first.', words: 'delete trash' };
      const b = { words: ['The shelf is deleted.', last && \`Everyone loses \${it}.\`] };`;
    const found = textsIn('apps/server/src/mcp/x.ts', source).map((t) => t.text);
    expect(found).toEqual(['The shelf is deleted.', 'Everyone loses ….']);
    const text = 'It moves. They lose it. Notes stay.';
    expect(wrongWith({ app: 'questions', text })).toEqual([]);
    expect(wrong(text)).toHaveLength(1);
  });

  it('may not be long', () => {
    expect(wrong('Can’t reach the server. Check your connection.')).toEqual([]);
    expect(wrong(`${'word '.repeat(17)}.`)).toEqual(['17 words in a sentence, 16 at most']);
    expect(wrong(`${'One two three four five six. '.repeat(4)}`)).toEqual([
      '4 sentences, 2 at most',
      '24 words, 22 at most',
    ]);
  });

  it('use the words of the list', () => {
    expect(wrong('Please check your connection.')).toHaveLength(1);
    expect(wrong('Delete “…”?')).toHaveLength(1);
    expect(wrong('Permanently delete “…”?')).toEqual([]);
    expect(wrong('Move “…” to trash?')).toEqual([]);
    expect(wrong('Delete older audio (…)…')).toEqual([]);
  });

  it('may not get more without the number that says so', () => {
    const text = {
      app: 'web' as const,
      file: 'x.tsx',
      line: 1,
      text: 'One two three four five six',
    };
    const most = { web: 6, android: 0, shared: 0, server: 0, questions: 0 };
    expect(problems([text], most)).toEqual([]);
    expect(problems([text, text], most)).toHaveLength(1);
    // A label costs nothing.
    expect(problems([text, { ...text, text: 'Move to trash' }], most)).toEqual([]);
    expect(problems([], { ...most, web: 60 })).toHaveLength(1);
  });
});
