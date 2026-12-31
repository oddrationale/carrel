/** What a program can check of "Text people see" in AGENTS.md. */
import { type App, type AppText, wordsIn } from './find.ts';

const IN_A_SENTENCE = 16;
const IN_A_TEXT = 22;
const SENTENCES = 2;
/** From this many words on, a text explains something instead of naming it. */
const LONG = 6;

/**
 * All words in the long texts of each app. A pull request that adds to them raises the number here, where a reviewer
 * sees it. One that takes some away lowers it.
 */
export const WORDS: Record<App, number> = {
  web: 403, // The terms have to be accepted where people sign in.
  android: 575, // The same line about the terms on the sign-in screen.
  shared: 968, // Members need to know the admin can read their chats, and what deleting their account takes away.
  server: 1354,
  questions: 265,
};
/** So much may be taken away before the number has to follow */
const SLACK = 25;

/** Texts that may be longer, and why. */
const LONGER: Record<string, string> = {
  'Didn’t change it? Someone else': 'someone lost their account: all steps to get it back',
  'They lose access now. On …': 'someone’s account: what is deleted, when, and what stays',
  'Call it without a code': 'for the agent',
  'Nothing was changed…': 'for the agent',
  'No other call that waited': 'for the agent',
};

/** What not to say, and what to say instead */
const INSTEAD: [RegExp, string][] = [
  [/\b(for good|forever)\b/i, 'permanently'],
  [/\b(put|bring|puts|brings)( \S+)? back\b/i, 'Restore'],
  [/\b(could|was|were)n[’']t\b|\bunable to\b/i, 'Can’t'],
  [/^Delete [^…]*…?[^…]*\?$/, '“Permanently delete …?”, or “Move to trash”'],
  // (Which one it is can change. The name alone is in the list of names that agents may not take.)
  [/\b(anthropic|langsmith)\b(?<!^anthropic(?=$))/i, '“AI service”, or nothing'],
  [/\bneeds a look\b/i, 'Needs attention'],
  [/\b(librarian|assistant|carrel ai)\b/i, 'Ask Carrel'],
  [/\bhome server\b/i, 'the server'],
  [/\band try again\b/i, 'only what to do first'],
  [/\bwill be able to\b/i, 'can'],
  [/\bin order to\b/i, 'to'],
  [/\b(at any time|whenever you like|don[’']t worry|no need to)\b/i, 'nothing: it only reassures'],
  [
    /\b(please|simply|easily|seamless\w*|successfully|sorry|oops)\b/i,
    'nothing: it adds no meaning',
  ],
  [/\b(note that|keep in mind|are you sure|here you can|(allows|lets) you)\b/i, 'the point itself'],
];
/** Names that people don't know. Agents and programs do. */
const IN_THE_APPS: [RegExp, string][] = [[/\beditions?\b/i, 'ebook, audiobook or file']];

const sentences = (text: string) => text.split(/(?<=[.!?:…][”)]?)\s+(?=[\p{Lu}“…])/u);

export const wordsInLong = (texts: AppText[], app: App): number =>
  texts
    .filter((t) => t.app === app)
    .map((t) => wordsIn(t.text))
    .filter((n) => n >= LONG)
    .reduce((a, b) => a + b, 0);

export function wrongWith({ app, text }: Pick<AppText, 'app' | 'text'>): string[] {
  const wrong = [...INSTEAD, ...(app === 'server' ? [] : IN_THE_APPS)].flatMap(([no, yes]) => {
    const said = no.exec(text)?.[0];
    return said ? [`“${said}”: say ${yes}`] : [];
  });
  if (Object.keys(LONGER).some((start) => text.startsWith(start))) return wrong;
  const all = sentences(text).map(wordsIn);
  const longest = Math.max(...all);
  const whole = text.split(/(?<=[.!?][”)]?)\s+(?=[\p{Lu}“])/u).length;
  // (A question lists all that happens.)
  if (app !== 'questions' && whole > SENTENCES)
    wrong.push(`${whole} sentences, ${SENTENCES} at most`);
  if (longest > IN_A_SENTENCE)
    wrong.push(`${longest} words in a sentence, ${IN_A_SENTENCE} at most`);
  if (wordsIn(text) > IN_A_TEXT) wrong.push(`${wordsIn(text)} words, ${IN_A_TEXT} at most`);
  return wrong;
}

export function problems(texts: AppText[], most = WORDS): string[] {
  const all = texts.flatMap((t) =>
    wrongWith(t).map((w) => `${t.file}:${t.line}  ${w}\n    ${t.text}`),
  );
  for (const app of Object.keys(most) as App[]) {
    const n = wordsInLong(texts, app);
    if (n > most[app])
      all.push(
        `${app}: the longer texts have ${n} words, up from ${most[app]}. Can a text go, or a better label replace it? ` +
          `If not, set ${n} in apps/admin/src/app-text/rules.ts.`,
      );
    else if (n < most[app] - SLACK)
      all.push(
        `${app}: the longer texts have only ${n} words now. Set that in apps/admin/src/app-text/rules.ts.`,
      );
  }
  return all;
}
