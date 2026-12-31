import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite-plus';
import { afterAll, beforeAll, expect, test, vi, type TestContext } from 'vite-plus/test';
import { BOOK, fakeCarrel } from './fake-chat';

vi.setConfig({ testTimeout: 30_000 });

let browser: Browser;
let vite: ViteDevServer;

const serve = async (target: string) => {
  const server = await createServer({
    server: { host: '127.0.0.1', port: 0, ws: false, proxy: { '/api': { target } } },
  });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('The test server did not start');
  return { server, url: `http://127.0.0.1:${address.port}` };
};
let url: string;
let fake: Awaited<ReturnType<typeof fakeCarrel>>;

beforeAll(async () => {
  fake = await fakeCarrel();
  ({ server: vite, url } = await serve(fake.url));
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || chromium.executablePath(),
  });
}, 30_000);
afterAll(async () => {
  await browser?.close();
  await vite?.close();
  fake?.stop();
});

async function open(
  path: string,
  onTestFinished: TestContext['onTestFinished'],
  {
    width = 1360,
    ...how
  }: { width?: number; role?: string; available?: boolean; on?: boolean } = {},
) {
  fake.chats.clear();
  fake.sent = [];
  fake.refuses = undefined;
  fake.down = false;
  fake.role = how.role ?? 'owner';
  fake.agent = { available: how.available ?? true, on: how.on ?? true, scope: 'read' };
  const context = await browser.newContext({ viewport: { width, height: 800 } });
  onTestFinished(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  await page.goto(url + path);
  return page;
}
const button = (page: Page) => page.getByTestId('ask-button').filter({ visible: true });
const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });
const messages = (page: Page) => page.getByTestId('ask-messages');
const ask = async (page: Page, words = 'Where does it begin?') => {
  await box(page).fill(words);
  await box(page).press('Enter');
  await expect.poll(() => fake.chat?.run?.open.size).toBe(1);
};
const answer = (page: Page, words: string) =>
  messages(page).getByTestId('markdown').getByText(words, { exact: true });
const reads = (page: Page, words: string) => answer(page, words).waitFor();
const says = (page: Page, words: string) =>
  messages(page).getByRole('status').getByText(words, { exact: true }).waitFor();
const asked = () => fake.sent.filter((s) => s.path.endsWith('/runs/stream'));

test('Settings turns it on and off, only for people with access', async ({ onTestFinished }) => {
  const page = await open('/settings', onTestFinished, { on: false });
  const ai = page.getByRole('region', { name: 'AI' });
  await ai.getByText('Uses a paid AI service that sees your questions and library.').waitFor();
  await ai.getByRole('radio', { name: 'Read only' }).click();
  await expect.poll(() => fake.agent.on).toBe(true);
  await expect
    .poll(() => ai.getByRole('radio', { name: 'Read only' }).getAttribute('aria-checked'))
    .toBe('true');
  await ai.getByRole('radio', { name: 'Full access' }).click();
  await expect.poll(() => fake.agent).toMatchObject({ on: true, scope: 'write' });
  await page.reload();
  await expect
    .poll(() => ai.getByRole('radio', { name: 'Full access' }).getAttribute('aria-checked'))
    .toBe('true');
  await ai.getByRole('radio', { name: 'Off' }).click();
  await expect.poll(() => fake.agent.on).toBe(false);
  const member = await open('/settings', onTestFinished, { role: 'member', on: false });
  await member
    .getByText(
      'Uses a paid AI service that sees your questions and library. Your admin can read your chats.',
    )
    .waitFor();
  for (const no of [
    { role: 'member', available: false, on: false },
    { available: false, on: false },
  ]) {
    const other = await open('/settings', onTestFinished, no);
    await other.getByRole('region', { name: 'App', exact: true }).waitFor();
    expect(await other.getByRole('region', { name: 'AI' }).count()).toBe(0);
  }
});

test('nothing of it shows or is loaded until it is on and opened', async ({ onTestFinished }) => {
  const off = await open('/', onTestFinished, { on: false });
  await off.getByTestId('library-search').waitFor();
  expect(await off.getByTestId('ask-button').count()).toBe(0);
  await off.goto(`${url}/ask`);
  await off.getByText('Ask Carrel is off').waitFor();

  const page = await open('/', onTestFinished);
  const loaded: string[] = [];
  page.on('request', (r) => void loaded.push(r.url()));
  await button(page).waitFor();
  expect(loaded.filter((u) => /langchain|AskCarrel/.test(u))).toEqual([]);
  await button(page).click();
  await box(page).waitFor();
  expect(loaded.some((u) => u.includes('AskCarrel'))).toBe(true);
  // From the keyboard: one can write at once, and closing leads back.
  expect(await box(page).evaluate((el) => el === document.activeElement)).toBe(true);
  await page.getByRole('button', { name: 'Close' }).click();
  expect(await button(page).evaluate((el) => el === document.activeElement)).toBe(true);
});

test('an answer comes word by word, and says when it looks something up', async ({
  onTestFinished,
}) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page);
  await says(page, 'Thinking…');
  fake.lookUp();
  await says(page, 'Working…');
  fake.found();
  fake.lookUp('execute');
  await says(page, 'Working with files…');
  fake.event('custom', { audio: { work: 'narrate', percent: 42 } });
  await says(page, 'Narrating… 42%');
  fake.found();
  fake.write('It begins ');
  await reads(page, 'It begins');
  fake.write('at **sea**.');
  await messages(page).locator('strong', { hasText: 'sea' }).waitFor();
  expect(await messages(page).innerText()).not.toMatch(/search_library|Found/);
  // Nothing is sent while it answers.
  await box(page).fill('And then?');
  await box(page).press('Enter');
  fake.end();
  await page.getByRole('button', { name: 'Send' }).waitFor();
  expect(asked()).toHaveLength(1);
  // A screen reader hears the answer once, in one piece.
  expect(await messages(page).getByRole('status').textContent()).toMatch(
    /^Carrel:\s+It begins at sea\.$/,
  );
  await page.getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => asked().length).toBe(2);
  expect(asked()[1]!.body.input.messages[0].content).toBe('And then?');
});

test('an answer can be reported, without the chat’s words', async ({ onTestFinished }) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page);
  const report = messages(page).getByRole('button', { name: 'Report a problem' });
  fake.write('At sea.');
  await reads(page, 'At sea.');
  // Not while it is being written.
  expect(await report.count()).toBe(0);
  fake.end();
  await report.click();
  await expect
    .poll(() => page.getByLabel('What went wrong?').inputValue())
    .toBe('Ask Carrel answer\n');
});

test('on the report page, an answer beside it is added to what was typed', async ({
  onTestFinished,
}) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  // (The panel is open there too, though nothing on that page opens it.)
  await page.goto(`${url}/settings/report`);
  await page.getByLabel('What went wrong?').fill('Too long.');
  await ask(page);
  fake.write('At sea.');
  fake.end();
  await messages(page).getByRole('button', { name: 'Report a problem' }).click();
  await expect
    .poll(() => page.getByLabel('What went wrong?').inputValue())
    .toBe('Ask Carrel answer\nToo long.');
});

test('Stop keeps the words, also for the agent', async ({ onTestFinished }) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page);
  fake.write('It begins at');
  await reads(page, 'It begins at');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(() => fake.sent.at(-1)?.path).toMatch(/\/stop$/);
  expect(fake.sent.at(-1)!.body).toEqual({ text: 'It begins at' });
  await page.getByRole('button', { name: 'Send' }).waitFor();
  await page.waitForTimeout(300);
  expect(await answer(page, 'It begins at').count()).toBe(1);
  expect(await page.getByRole('alert').count()).toBe(0);
});

test('a reload and a lost connection go on by themselves', async ({ onTestFinished }) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page);
  fake.write('One');
  await reads(page, 'One');
  await page.reload();
  await reads(page, 'One');
  fake.write(' two');
  await reads(page, 'One two');
  fake.down = true;
  fake.cut();
  await says(page, 'Waiting for connection…');
  fake.down = false;
  fake.write(' three');
  await reads(page, 'One two three');
  fake.end();
  await page.getByRole('button', { name: 'Send' }).waitFor();
  expect(await answer(page, 'One two three').count()).toBe(1);
  expect(await messages(page).getByText('Where does it begin?').count()).toBe(1);
  expect(asked()).toHaveLength(1);
});

test('the shared chat shows the spending limit even after part of an answer', async ({
  onTestFinished,
}) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page);
  fake.write('The first chapter');
  await reads(page, 'The first chapter');
  const limit = 'AI spending limit reached. Try again next month.';
  fake.fail('agent_limit', limit);
  await page.getByRole('alert').getByText(limit).waitFor();
});

test('what goes wrong is said in one line, and Try again asks once more', async ({
  onTestFinished,
}) => {
  const page = await open('/', onTestFinished);
  const alert = page.getByRole('alert');
  const again = page.getByRole('button', { name: 'Try again' });
  await button(page).click();
  // Refused before it reached the agent.
  fake.refuses = {
    status: 409,
    code: 'agent_off',
    message: 'Turn on Ask Carrel in Settings first.',
  };
  await box(page).fill('Hello?');
  await box(page).press('Enter');
  await alert.getByText('Turn on Ask Carrel in Settings first.').waitFor();
  fake.refuses = undefined;
  await again.click();
  await expect.poll(() => fake.chat?.run?.open.size).toBe(1);
  // From the agent.
  fake.fail('agent_limit', 'AI spending limit reached. Try again next month.');
  await alert.getByText('AI spending limit reached. Try again next month.').waitFor();
  // Nobody answers at all.
  fake.down = true;
  await again.click();
  await alert.getByText('Can’t reach the server. Check your connection.').waitFor();
  fake.down = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => fake.chat.run!.open.size).toBe(1);
  fake.write('Hello!');
  fake.end();
  await reads(page, 'Hello!');
  expect(await alert.count()).toBe(0);
  expect(await messages(page).getByText('Hello?').count()).toBe(1);
  expect(fake.chat.messages.filter((m) => m.type === 'human')).toHaveLength(1);
});

test('a message that arrived goes out again only after Try again', async ({ onTestFinished }) => {
  const page = await open('/', onTestFinished);
  const alert = page.getByRole('alert');
  const again = page.getByRole('button', { name: 'Try again' });
  await button(page).click();
  await ask(page, 'Make ten cards');
  // The connection is lost for good, and meanwhile the answer ends without a word.
  fake.down = true;
  fake.close();
  await alert.getByText('Can’t reach the server.').waitFor({ timeout: 15_000 });
  fake.down = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await alert.getByText('Something went wrong. Try again.').waitFor();
  expect(asked()).toHaveLength(1);
  await again.click();
  await expect.poll(() => fake.chat.run!.open.size).toBe(1);
  expect(asked()).toHaveLength(2);
  fake.write('Done.');
  fake.end();
  await reads(page, 'Done.');
  expect(await alert.count()).toBe(0);
  expect(await messages(page).getByText('Make ten cards').count()).toBe(1);
});

test('after a No, the request isn’t made anew in a chat that was opened again', async ({
  onTestFinished,
}) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page, 'Delete it');
  fake.lookUp();
  fake.ask(WORDS);
  await no(page).click();
  await expect.poll(() => asked().length).toBe(2);
  // (As Carrel keeps it: own-agent.ts)
  fake.chat.messages.push({ id: 'no-t1', type: 'tool', tool_call_id: 't1', content: '' });
  await page.reload();
  await expect.poll(() => fake.chat.run!.open.size).toBe(1);
  fake.fail('agent_failed', 'Something went wrong. Try again.');
  const again = page.getByRole('button', { name: 'Try again' });
  await again.click();
  await again.waitFor({ state: 'detached' });
  expect(asked()).toHaveLength(2);
});

test('nothing in an answer runs or loads, and a passage opens here', async ({ onTestFinished }) => {
  const page = await open('/', onTestFinished);
  const elsewhere: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(url)) elsewhere.push(r.url());
  });
  await button(page).click();
  await ask(page);
  fake.write(
    `<img src="https://evil.test/a.png" onerror="alert(1)"> ![x](https://evil.test/b.png)\n\n` +
      `[bad](javascript:alert(1)) [away](https://away.test/?q=1)\n\n` +
      `[empty](https://) [open](https://[) [odd](http://%)\n\n` +
      `[Chapter 1](https://carrel.test/read/${BOOK}?href=c1.xhtml&q=It+was)`,
  );
  fake.end();
  const passage = messages(page).getByRole('link', { name: 'Chapter 1' });
  await passage.waitFor();
  expect(await messages(page).locator('img, script, iframe').count()).toBe(0);
  expect(await messages(page).getByRole('link', { name: 'bad' }).count()).toBe(0);
  // What isn't an address stays as words, and the chat stays there.
  await messages(page).getByTestId('markdown').getByText('empty open odd').waitFor();
  expect(
    await messages(page)
      .getByRole('link', { name: /empty|open|odd/ })
      .count(),
  ).toBe(0);
  const away = messages(page).getByRole('link', { name: 'away' });
  expect(await away.getAttribute('rel')).toContain('noreferrer');
  await messages(page).getByTestId('markdown').getByText('(away.test)').waitFor();
  expect(elsewhere).toEqual([]);
  await passage.click();
  await expect.poll(() => page.url()).toBe(`${url}/read/${BOOK}?href=c1.xhtml&q=It+was`);
  await page.goBack();
  await passage.waitFor();
});

test('chats are listed, opened, and deleted after a question', async ({ onTestFinished }) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page, 'First question');
  fake.write('First answer');
  fake.end();
  await reads(page, 'First answer');
  await page.getByRole('button', { name: 'New chat' }).click();
  await answer(page, 'First answer').waitFor({ state: 'detached' });
  await ask(page, 'Second question');
  fake.write('Second answer');
  fake.end();
  await reads(page, 'Second answer');
  await page.getByRole('button', { name: 'Chats' }).click();
  await page.getByRole('button', { name: /^First question/ }).click();
  await reads(page, 'First answer');

  await page.getByRole('button', { name: 'Chats' }).click();
  await page.getByRole('button', { name: 'Delete “First question”' }).click();
  const dialog = page.getByRole('dialog', { name: 'Permanently delete chat “First question”?' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(fake.chats.size).toBe(2);
  await page.getByRole('button', { name: 'Delete “First question”' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await dialog.waitFor({ state: 'detached' });
  expect([...fake.chats.values()].map((c) => c.title)).toEqual(['Second question']);
  // The one that was open is gone: the next is a new one.
  await page.getByRole('button', { name: 'Chats' }).click();
  await box(page).waitFor();
  expect(await messages(page).innerText()).toBe('');
});

test('on a narrow window it is a page, and from a book it starts with the book', async ({
  onTestFinished,
}) => {
  const page = await open(`/books/${BOOK}`, onTestFinished, { width: 390 });
  await page.getByRole('button', { name: 'Ask about this book' }).click();
  await expect.poll(() => page.url()).toBe(`${url}/ask`);
  await page.getByRole('heading', { level: 1, name: 'Ask Carrel' }).waitFor();
  expect(await box(page).inputValue()).toBe('About “A Made-up Voyage” by R. Example: ');
  await box(page).press('End');
  await box(page).pressSequentially('how does it end?');
  await box(page).press('Enter');
  await expect.poll(() => asked().length).toBe(1);
  expect(asked()[0]!.body.input.messages[0].content).toBe(
    'About “A Made-up Voyage” by R. Example: how does it end?',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole('button', { name: 'Back' }).click();
  await expect.poll(() => page.url()).toBe(`${url}/books/${BOOK}`);
});

const WORDS = '“A Made-up Voyage” leaves your library.\nYou can restore it for 30 days.';
const yes = (page: Page) =>
  messages(page).getByRole('button', {
    name: /^(Delete|Move to trash|Restore|Share|Stop sharing|Move|Continue)$/,
  });
const no = (page: Page) => messages(page).getByRole('button', { name: 'Cancel' });

test('Carrel’s question has Yes and No, also after a reload, and the answer goes on', async ({
  onTestFinished,
}) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page, 'Delete it');
  fake.lookUp();
  fake.ask(WORDS);
  await messages(page).getByRole('alert').getByText('You can restore it for 30 days.').waitFor();
  await page.reload();
  await yes(page).waitFor();
  expect(await messages(page).getByRole('alert').innerText()).toBe(WORDS);
  expect(await yes(page).innerText()).toBe('Move to trash');
  expect(await yes(page).getAttribute('aria-describedby')).toBe('agree_0');
  expect(await messages(page).innerText()).not.toContain('move_to_trash');

  await yes(page).click();
  await expect.poll(() => asked().length).toBe(2);
  expect(asked()[1]!.body.command.resume).toEqual({
    stop0: { responses: { agree_0: { action: 'accept' } } },
  });
  expect(asked()[1]!.body.input ?? null).toBeNull();
  await expect.poll(() => yes(page).count()).toBe(0);
  fake.found();
  fake.write('It is in the trash.');
  fake.end();
  await reads(page, 'It is in the trash.');
  await page.getByRole('button', { name: 'Send' }).waitFor();
  expect(await yes(page).count()).toBe(0);
});

test('two questions come one after the other', async ({ onTestFinished }) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page, 'Delete both');
  fake.lookUp();
  fake.ask('The first one goes.', 'The second one goes.');
  const words = () => messages(page).getByRole('alert').allInnerTexts();
  await expect.poll(words).toEqual(['The first one goes.']);
  const red = () => yes(page).evaluate((b) => b.classList.contains('btn-danger-outline'));
  expect(await red()).toBe(true);
  await yes(page).click();
  await expect.poll(() => asked().length).toBe(2);
  expect(asked()[1]!.body.command.resume).toEqual({
    stop0: { responses: { agree_0: { action: 'accept' } } },
  });
  fake.stopped();
  await expect.poll(words).toEqual(['The second one goes.']);
  // (This one brings something back.)
  expect(await yes(page).innerText()).toBe('Restore');
  expect(await red()).toBe(false);
  await no(page).click();
  await expect.poll(() => asked().length).toBe(3);
  expect(asked()[2]!.body.command.resume).toEqual({
    stop1: { responses: { agree_1: { action: 'decline' } } },
  });
  fake.found();
  fake.write('Then I leave the second one.');
  fake.end();
  await reads(page, 'Then I leave the second one.');
  expect(await yes(page).count()).toBe(0);
});

test('a message instead of an answer is no yes', async ({ onTestFinished }) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page, 'Delete it');
  fake.lookUp();
  fake.ask(WORDS);
  await yes(page).waitFor();
  await ask(page, 'yes');
  expect(asked()[1]!.body.command ?? null).toBeNull();
  expect(await yes(page).count()).toBe(0);
  fake.write('Nothing was changed.');
  fake.end();
  await reads(page, 'Nothing was changed.');
  await page.getByRole('button', { name: 'Send' }).waitFor();
  expect(await yes(page).count()).toBe(0);
});

test('a question that was answered elsewhere is taken away', async ({ onTestFinished }) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page, 'Delete it');
  fake.lookUp();
  fake.ask(WORDS);
  await yes(page).waitFor();
  fake.chat.asks = [];
  fake.chat.messages.push({ id: 'a2', type: 'ai', content: 'Done.' });
  await yes(page).click();
  await page.getByText('This chat has changed. Open it again.').first().waitFor();
  await reads(page, 'Done.');
  expect(await yes(page).count()).toBe(0);
});

test('an answer that didn’t arrive is asked for again, and never the request before it', async ({
  onTestFinished,
}) => {
  const page = await open('/', onTestFinished);
  await button(page).click();
  await ask(page, 'Delete it');
  fake.lookUp();
  fake.ask(WORDS);
  const again = page.getByRole('button', { name: 'Try again' });
  for (const answer of [no, yes]) {
    fake.refuses = { status: 502, code: 'agent_unavailable', message: 'Try again later.' };
    await answer(page).click();
    await page.getByText('Try again later.').first().waitFor();
    await yes(page).waitFor();
    expect(await again.count()).toBe(0);
    fake.refuses = undefined;
  }
  // Nor when nobody can say whether it's still open.
  let lost = 0;
  page.on('response', (r) => {
    if (r.url().endsWith('/state') && r.status() >= 500) lost++;
  });
  fake.down = true;
  await no(page).click();
  // (It tries twice by itself.)
  await expect.poll(() => lost, { timeout: 5_000 }).toBe(2);
  await again.waitFor();
  expect(await yes(page).count()).toBe(0);
  fake.down = false;
  await again.click();
  await yes(page).waitFor();
  await no(page).click();
  await expect.poll(() => fake.chat.asks).toEqual([]);
  expect(asked().map((a) => !!a.body.command)).toEqual([false, true, true, true, true]);
  // The answer to it breaks off: that isn't the request anew either.
  fake.fail('agent_failed', 'Something went wrong. Try again.');
  await again.click();
  await again.waitFor({ state: 'detached' });
  expect(asked()).toHaveLength(5);
});
