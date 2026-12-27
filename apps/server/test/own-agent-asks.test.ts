/**
 * Full access for Ask Carrel: before Carrel's own agent deletes something or changes what others see, Carrel asks the
 * person itself. The agent's model never gets a code, and a yes counts for just the question it was given to.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vite-plus/test';
import { createAccessToken } from '../src/services/tokens.js';
import { shareBook, stopSharingBook } from '../src/services/sharing.js';
import {
  asOther,
  asOwner,
  app,
  codeIn,
  connectAs,
  ctx,
  library,
  ORIGIN,
  owner,
  reset,
  startWorld,
  stopWorld,
  use,
} from './access-world.js';
import { MARK, sound } from './full-library.js';
import { idIn } from './id-in.js';

let agent: Client;
beforeAll(() => startWorld('own_agent_asks'));
afterAll(stopWorld);
beforeEach(async () => {
  await reset();
  agent = await connect();
});

/** As LangSmith's client says it: it can put questions to a person. */
async function connect(scope: 'read' | 'write' = 'write') {
  await ctx.sql`delete from access_tokens where own_agent`;
  const { token } = await createAccessToken(
    owner.ctx,
    { name: 'Ask Carrel', scope },
    { ownAgent: true },
  );
  return connectAs(token, { elicitation: { form: {} } });
}
interface Answer {
  /** The question, when there is one */
  name?: string;
  words?: string;
  text: string;
  isError: boolean;
}
async function call(tool: string, args: object, answers?: Record<string, string>): Promise<Answer> {
  const inputResponses =
    answers &&
    Object.fromEntries(
      Object.entries(answers).map(([name, action]) => [
        name,
        action === 'accept' ? { action, content: {} } : { action },
      ]),
    );
  const params = { name: tool, arguments: args as Record<string, unknown>, inputResponses };
  const r: any = await agent.callTool(params, { allowInputRequired: true } as object);
  const [[name, question] = []] = Object.entries(r.inputRequests ?? {}) as [string, any][];
  return {
    ...(name ? { name, words: question.params.message } : {}),
    text: String(r.content?.[0]?.text),
    isError: !!r.isError,
  };
}
const titles = async (as = asOwner) =>
  (await as('GET', '/books')).items.map((b: any) => b.title).sort();
const changes = async () => (await asOwner('GET', '/access-tokens/activity')).items;
const [DAYS, NIGHTS] = [`${MARK} Days`, `${MARK} Nights`];
const chapter = async () => {
  const res = await app.request(`${ORIGIN}/api/v1/uploads?name=more.mp3`, {
    method: 'POST',
    headers: { authorization: `Bearer ${owner.writeToken}` },
    body: new Uint8Array(sound(ctx.config.workDir, 'More')),
  });
  return { upload_id: ((await res.json()) as { id: string }).id };
};
const trash = () => ({ book_ids: [library.book] });

it('asks in Carrel’s words, does it after a yes, and Recent changes says who it was', async () => {
  const before = (await changes()).length;
  const q = await call('move_to_trash', trash());
  expect(q.words).toMatch(new RegExp(`^“${NIGHTS} by .*” leaves your library\\.`));
  expect(q.words).toMatch(/\nDo you want this\?$/);
  expect(q.words).not.toMatch(/code|Nothing was changed|move_to_trash/);
  expect(await titles()).toEqual([DAYS, NIGHTS]);
  expect(await changes()).toHaveLength(before);

  const done = await call('move_to_trash', trash(), { [q.name!]: 'accept' });
  expect(done).toMatchObject({ isError: false });
  expect(done.text).toMatch(/^Moved .* to trash\./);
  expect(await titles()).toEqual([DAYS]);
  // (Whatever the program calls itself.)
  expect((await changes())[0]).toMatchObject({ tool: 'move_to_trash', client: 'Ask Carrel' });
  // The same yes once more does nothing more.
  await asOwner('POST', `/trash/${library.book}/restore`);
  expect((await call('move_to_trash', trash(), { [q.name!]: 'accept' })).name).toBeDefined();
  expect(await titles()).toEqual([DAYS, NIGHTS]);
});

it('does nothing without a yes to just this', async () => {
  const q = await call('move_to_trash', trash());
  const other = await call('move_to_trash', { book_ids: [library.other] });
  expect(other.name).not.toBe(q.name);
  // (What a No in the chat does: own-agent-no.test.ts.)
  for (const answers of [
    { [q.name!]: 'decline' },
    { [q.name!]: 'cancel' },
    { [other.name!]: 'accept' },
    { agree_000000000000: 'accept' },
    {},
  ])
    expect(await call('move_to_trash', trash(), answers)).toMatchObject({ name: q.name });
  expect(await titles()).toEqual([DAYS, NIGHTS]);
});

it('asks again when it’s about something else by now, also with the same words', async () => {
  const q = await call('move_to_trash', trash());
  await shareBook(owner.ctx, library.book);
  const shared = await call('move_to_trash', trash(), { [q.name!]: 'accept' });
  expect(shared.words).toContain('You share it.');
  await stopSharingBook(owner.ctx, library.book);
  const again = await call('move_to_trash', trash(), { [q.name!]: 'accept' });
  expect(again.words).toBe(q.words);
  expect(again.name).not.toBe(q.name);
  // Another token is another agent: what was said to the one before is no yes for it.
  agent = await connect();
  expect((await call('move_to_trash', trash(), { [again.name!]: 'accept' })).name).toBeDefined();
  expect(await titles()).toEqual([DAYS, NIGHTS]);
});

it('a yes from yesterday is asked again', async () => {
  const q = await call('move_to_trash', trash());
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 3_600_000);
  const late = await call('move_to_trash', trash(), { [q.name!]: 'accept' });
  vi.restoreAllMocks();
  expect(late.name).toBeDefined();
  expect(await titles()).toEqual([DAYS, NIGHTS]);
});

it('asks before others see something', async () => {
  const args = { book_ids: [library.book], shared: true };
  const q = await call('set_sharing', args);
  expect(q.words).toMatch(/^Share .*\?\nEveryone on this server/);
  expect(q.words).not.toContain('Do you want this?');
  expect(await titles(asOther)).toEqual([]);
  await call('set_sharing', args, { [q.name!]: 'accept' });
  expect(await titles(asOther)).toEqual([NIGHTS]);
});

it('never tells the model about codes, and takes none from it', async () => {
  const theirs = await connectAs(owner.writeToken);
  const [mine, others] = await Promise.all([agent, theirs].map((c) => c.listTools()));
  const takeCode = (l: typeof mine) =>
    l!.tools.filter((t) => 'code' in t.inputSchema.properties!).map((t) => t.name);
  expect(mine!.tools.map((t) => t.name)).toEqual(others!.tools.map((t) => t.name));
  expect(takeCode(others)).toContain('delete_for_good');
  expect(takeCode(mine)).toEqual([]);
  expect(JSON.stringify(mine) + agent.getInstructions()).not.toMatch(/\bcodes?\b/);
  expect(theirs.getInstructions()).toContain('without a code');

  // Nor when a yes counts for later chapters too.
  await shareBook(owner.ctx, library.book);
  const chapters = [{ upload_id: library.audio }];
  const add = { edition_id: library.audiobook, chapters };
  const q = await call('add_chapter_audio', add);
  const added = await call('add_chapter_audio', add, { [q.name!]: 'accept' });
  expect(added.text).toMatch(/^Added audio for 1 chapter/);
  expect(added.text).not.toMatch(/\bcodes?\b/);
  await stopSharingBook(owner.ctx, library.book);

  // One that another agent got is no use either.
  const { text } = await use(theirs, 'move_to_trash', trash());
  const sent = await use(agent, 'move_to_trash', { ...trash(), code: codeIn(text) });
  expect(sent.isError).toBe(true);
  expect(await titles()).toEqual([DAYS, NIGHTS]);
});

it('a yes to the audio of one chapter counts for the later ones, for as long as the same people see them', async () => {
  const args = async (edition_id = library.audiobook) => ({
    edition_id,
    chapters: [await chapter()],
  });
  const add = async (id?: string) => call('add_chapter_audio', await args(id));
  await shareBook(owner.ctx, library.book);
  const first = await args();
  const q = await call('add_chapter_audio', first);
  // (Asked, but not answered yet.)
  expect((await add()).name).toBe(q.name);
  await call('add_chapter_audio', first, { [q.name!]: 'accept' });
  expect((await add()).text).toMatch(/^Added audio for 1 chapter/);

  // It's no yes to anything else, nor for another agent.
  expect((await call('move_to_trash', trash())).name).toBeDefined();
  const theirs = await connectAs(owner.writeToken);
  expect((await use(theirs, 'add_chapter_audio', await args())).text).toMatch(/^Nothing was/);
  await stopSharingBook(owner.ctx, library.book);
  await shareBook(owner.ctx, library.book);
  expect((await add()).name).toBeDefined();

  // A new audiobook is asked about when it gets its first later chapter, and then no more.
  const whole = {
    book_id: library.book,
    files: [await chapter()],
    title: 'Aloud',
    origin: 'made',
    chapter_audio: true,
    share_with_everyone: true,
  };
  const { name } = await call('add_book', whole);
  const { text } = await call('add_book', whole, { [name!]: 'accept' });
  const made = await idIn(ctx.sql, 'edition', text);
  const later = await args(made);
  const again = await call('add_chapter_audio', later);
  await call('add_chapter_audio', later, { [again.name!]: 'accept' });
  expect((await add(made)).text).toMatch(/^Added audio for 1 chapter/);
});

it('other agents still ask themselves, whatever their app can do', async () => {
  agent = await connectAs(owner.writeToken, { elicitation: { form: {} } });
  const { text, name } = await call('move_to_trash', trash());
  expect(name).toBeUndefined();
  expect(codeIn(text)).toBeDefined();
});

it('changes nothing for an app that can’t ask, or with Read only', async () => {
  const { token } = await createAccessToken(
    owner.ctx,
    { name: 'x', scope: 'write' },
    { ownAgent: false },
  );
  await ctx.sql`delete from access_tokens where own_agent`;
  await ctx.sql`update access_tokens set own_agent = true where name = 'x'`;
  const cant = await use(await connectAs(token), 'move_to_trash', trash());
  expect(cant.isError).toBe(true);
  agent = await connect('read');
  expect((await agent.listTools()).tools.map((t) => t.name)).not.toContain('move_to_trash');
  expect(agent.getInstructions()).toContain('Full access in Settings → AI');
  expect(await titles()).toEqual([DAYS, NIGHTS]);
});
