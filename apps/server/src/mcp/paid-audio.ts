/** How Ask Carrel gets leave to spend money on a book's narration or transcript. */
import { z } from 'zod';
import { badRequest, notFound } from '../lib/http.js';
import { getEdition, summariesByIds } from '../services/books.js';
import { askedFor, lastAllowance, MOST_USD, openAllowance } from '../services/paid-audio.js';
import { agreedCode, byline, mustAgree } from './agree.js';
import { ADDS, AskFirst, writeTool, type ToolEnv } from './env.js';
import { count } from './format.js';
import { anId } from './read-tools.js';

const TOOL = 'ask_about_cost';
/** Those that the skill's script knows by name (narrate.py) */
const VOICES = ['Laura', 'Ethan', 'Hannah', 'Adrian', 'Jordan', 'Sarah', 'Selene'] as const;

export function registerPaidAudio(env: ToolEnv) {
  // Other agents work with their own keys.
  if (!env.paidAudio) return;
  const { ctx, who } = env;
  writeTool(
    env,
    TOOL,
    {
      title: 'Ask before paid audio work',
      description:
        'Shows the user the price and asks if you may spend up to max_usd to narrate this ebook or transcribe this audiobook. Say and ask nothing before it. ' +
        'Paid requests fail without their yes, or past the amount. ' +
        'It counts for this chat, this edition and 3 days. A new yes replaces the last one of its kind.',
      input: z.object({
        edition_id: anId,
        work: z.enum(['narrate', 'transcribe']),
        max_usd: z
          .number()
          .positive()
          .max(MOST_USD)
          .describe(
            'What the skill’s `plan` says for fish-audio/s3-pro (narrate) or elevenlabs/scribe-v3 (transcribe), and a tenth more',
          ),
        chapters: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('How many, if not the whole book. One, if they want to hear it first'),
        voice: z.enum(VOICES).optional().describe('For narrate. Laura, unless they want another'),
        code: agreedCode,
      }),
      annotations: { ...ADDS, idempotentHint: false },
    },
    async ({ edition_id, work, max_usd, chapters, voice, code }) => {
      const edition = await getEdition(ctx, edition_id);
      if (edition.kind !== (work === 'narrate' ? 'ebook' : 'audiobook'))
        throw badRequest(
          work === 'narrate'
            ? 'Only an ebook can be narrated.'
            : 'Only an audiobook can be transcribed.',
        );
      const [book] = edition.bookId ? await summariesByIds(ctx, [edition.bookId]) : [];
      if (!book) throw notFound('Edition not found.');
      const usd = Math.ceil(max_usd * 100 - 1e-6) / 100;
      const what = chapters ? `${count(chapters, 'chapter')} of ${byline(book)}` : byline(book);
      const question = {
        // (Each yes counts once: after it, the same question is another one.)
        about: [edition.id, work, usd, await lastAllowance(ctx, who.tokenId)],
        words: [
          work === 'narrate'
            ? `Narrate ${what}${voice ? ` with ${voice}’s voice` : ''} for up to $${usd.toFixed(2)}?`
            : `Transcribe ${what} for up to $${usd.toFixed(2)}?`,
          `The ${work === 'narrate' ? 'text' : 'audio'} goes to a paid service.`,
        ],
      };
      try {
        mustAgree(env, TOOL, code, question);
      } catch (e) {
        if (e instanceof AskFirst)
          await askedFor(ctx, who.tokenId, { edition: edition.id, work, usd, mark: e.mark });
        throw e;
      }
      // (Carrel itself heard the yes, in the chat. What the agent says about it doesn't count.)
      if (!code || !(await openAllowance(ctx, who.tokenId, code)))
        throw badRequest('The user hasn’t said yes to this in the chat.');
      const run =
        work === 'narrate'
          ? `narrate-book/scripts/narrate.py run ebook.json --voice ${voice ?? 'Laura'}`
          : 'transcribe-audiobook/scripts/transcribe.py run audiobook.json';
      return [
        `They said yes. You can spend up to $${usd.toFixed(2)}. Run this with the skill’s work file${chapters ? ' and --chapters' : ''}:`,
        `python3 /opt/skills/${run} --work . --ask-carrel --max-cost ${usd.toFixed(2)}`,
        'If they agreed to an amount for this folder before, --max-cost is both together. ' +
          'Run it in the foreground. It starts no new requests after two minutes. ' +
          'After a dropped connection or “Not done yet”, run the same command again. ' +
          'If it doesn’t know --ask-carrel, this chat is too old: ask them to start a new one.',
      ].join('\n');
    },
  );
}
