/**
 * Someone's own account through an agent: settings, devices, connections and recent changes.
 * (That each tool is only for its own person's things: access*.test.ts.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  agentAgrees,
  agentSays,
  asOther,
  asOwner,
  connectAs,
  ctx,
  everyRow,
  library,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
  use,
} from './access-world.js';
import { MARK } from './full-library.js';

beforeAll(() => startWorld('agent_account'));
afterAll(stopWorld);
beforeEach(reset);

const says = (tool: string, args: Record<string, unknown> = {}) => agentSays(owner, tool, args);
const rows = async () => {
  const { access_tokens: _a, sessions: _s, ...all } = await everyRow();
  return all;
};
/** What the agent is told instead. Nothing changes. */
async function refused(tool: string, args: Record<string, unknown>): Promise<string> {
  const before = await rows();
  const a = await use(await connectAs(owner.writeToken), tool, args);
  expect(a.isError, a.text).toBe(true);
  expect(await rows()).toEqual(before);
  return a.text;
}
const changes = async () => (await asOwner('GET', '/access-tokens/activity')).items;
const idIn = (text: string) => Number(/change_id: (\d+)/.exec(text)![1]);

describe('the account', () => {
  it('shows settings, devices and connections, and where the person ends them', async () => {
    const text = await says('account_overview');
    expect(text).toContain('- new cards a day: 10\n- time zone: the server’s, ');
    expect(text).toContain('- appearance: dark');
    const devices = (await asOwner('GET', '/auth/devices')).items;
    expect(text).toContain(`Signed in on ${devices.length} devices:`);
    expect(text).toMatch(
      new RegExp(`- “${MARK} phone” · app · signed in 20\\d\\d-\\d\\d-\\d\\d · last used 20`),
    );
    expect(text).toContain('sign one out in Settings, Devices and password');
    expect(text).toContain('end one in Settings, Connections');
    const { items } = await asOwner('GET', '/access-tokens');
    expect(text).toContain(`${items.length} connections:`);
    expect(text.match(/the one you’re using/g)).toHaveLength(1);
    expect(text).toMatch(/Access token · Full access · the one you’re using/);
    expect(text).toMatch(/Access token · Read only · not used yet/);
  });

  it('says nothing about signing in, and nothing a connection could be used with', async () => {
    const text = await says('account_overview');
    const { items } = await asOwner('GET', '/access-tokens');
    const [me] = await ctx.sql`select email from users where id = ${owner.id}::uuid`;
    for (const secret of [me!.email, owner.writeToken, owner.readToken])
      expect(text).not.toContain(secret);
    for (const t of items) {
      expect(text).not.toContain(t.id);
      expect(text).not.toContain(t.hint);
    }
  });
});

describe('settings', () => {
  it('change alone, and are kept with how they were', async () => {
    const text = await says('update_settings', { new_cards_per_day: 30 });
    expect(text).toBe('Changed to new cards a day: 30. Before: new cards a day: 10.');
    expect(await asOwner('GET', '/settings')).toEqual({ newCardsPerDay: 30, theme: 'dark' });
    expect((await changes())[0]).toMatchObject({
      tool: 'update_settings',
      summary: 'Changed settings to new cards a day: 30 (before: new cards a day: 10)',
    });
    expect(await asOther('GET', '/settings')).toEqual({ newCardsPerDay: 20, theme: 'system' });
  });

  it('change together, and only what differs is told', async () => {
    const text = await says('update_settings', {
      new_cards_per_day: 10,
      time_zone: 'europe/paris',
      appearance: 'system',
    });
    expect(text).toMatch(
      /^Changed to time zone: Europe\/Paris; appearance: follows the device\. Before: time zone: the server’s, .+; appearance: dark\.\n.*Android app keeps its own/,
    );
    expect(await asOwner('GET', '/settings')).toEqual({
      newCardsPerDay: 10,
      theme: 'system',
      timeZone: 'Europe/Paris',
    });
    const before = await rows();
    expect(await says('update_settings', { time_zone: 'Europe/Paris' })).toMatch(
      /^It’s like that already, so nothing was changed\./,
    );
    expect(await rows()).toEqual(before);
  });

  it('refuse what they can’t be', async () => {
    expect(await refused('update_settings', {})).toMatch(/^Give at least one/);
    // (With one that is right: nothing of it is saved.)
    for (const time_zone of ['Mars/Olympus', '+02:00', ''])
      expect(await refused('update_settings', { time_zone, new_cards_per_day: 30 })).toMatch(
        /doesn’t know that time zone/,
      );
    await refused('update_settings', { new_cards_per_day: 15 });
    await refused('update_settings', { appearance: 'sepia' });
  });
});

describe('recent changes', () => {
  it('are listed newest first, a page at a time', async () => {
    await says('create_shelf', { name: 'Whales' });
    await says('update_settings', { new_cards_per_day: 30 });
    const all = (await changes()).map((c: any) => c.id);
    expect(all.length).toBeGreaterThan(2);
    const text = await says('list_recent_changes', { limit: 2 });
    const [first, second, more] = text.split('\n');
    expect(first).toMatch(
      /^- 20\d\d-\d\d-\d\d \d\d:\d\d UTC: Changed settings to new cards a day: 30 .* · by .+ · change_id: \d+$/,
    );
    expect(second).toContain('“Whales”');
    expect(more).toBe(`More: list_recent_changes with before: ${all[1]}`);
    const rest = await says('list_recent_changes', { before: all[1] });
    expect([...rest.matchAll(/change_id: (\d+)/g)].map((m) => Number(m[1]))).toEqual(all.slice(2));
    expect(rest).not.toContain('More:');
    expect(await says('list_recent_changes', { before: all.at(-1) })).toBe(
      'No changes before that one.',
    );
  });

  it('are cut short in the list, and whole one at a time', async () => {
    const ids: string[] = [];
    for (const n of [1, 2, 3, 4, 5])
      ids.push(
        (
          await asOwner('POST', '/cards', {
            bookId: library.book,
            question: `Q${n}?`,
            answer: `A${n}`,
          })
        ).id,
      );
    await agentAgrees(owner, 'delete_cards', { card_ids: ids });
    const text = await says('list_recent_changes', { limit: 1 });
    expect(text).toContain('Deleted 5 cards · “');
    expect(text).toMatch(
      /\n {2}What was on them: Q: .*; Q: .*; Q: .*; and 2 more, see this change/,
    );
    const whole = await says('list_recent_changes', { change_id: idIn(text) });
    for (const n of [1, 2, 3, 4, 5]) expect(whole).toContain(`Q: Q${n}? A: A${n}`);
    expect(whole.split('\n')).toHaveLength(7);
  });

  it('are only the person’s own', async () => {
    const theirs = (await changes())[0].id;
    expect(await agentSays(other, 'list_recent_changes', {})).toBe(
      'No agent has changed anything in the last 90 days.',
    );
    const a = await use(await connectAs(other.writeToken), 'list_recent_changes', {
      change_id: theirs,
    });
    expect(a).toMatchObject({ isError: true, text: expect.stringMatching(/^That change wasn’t/) });
    expect(await agentSays(other, 'list_recent_changes', { before: theirs + 1 })).toBe(
      'No changes before that one.',
    );
  });
});
