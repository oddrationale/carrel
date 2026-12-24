/**
 * The user's own account: their settings, where they are signed in, what is connected, and what agents changed.
 * Signing out a device, ending a connection and how someone signs in stay with the person, in the app.
 */
import { z } from 'zod';
import {
  connectedBy,
  detailsLabel,
  deviceTimeZone,
  knownTimeZone,
  NewCardsPerDay,
  scopeLabel,
  Theme,
  type PatchSettingsRequest,
  type Settings,
  type TokenActivityItem,
} from '@carrel/shared';
import { getSettings, patchSettings } from '../services/settings.js';
import { listDevices } from '../services/sign-in.js';
import { getActivity, listActivity, listAccessTokens } from '../services/tokens.js';
import { badRequest } from '../lib/http.js';
import { fullReadTool, noteChange, REPLACES, writeTool, type ToolEnv } from './env.js';
import { count, plain, quoted } from './format.js';

const day = (iso: string) => iso.slice(0, 10);
const minute = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

const LOOKS_LIKE = { system: 'follows the device', light: 'light', dark: 'dark' };
/** Each setting, as said in answers and in Recent changes. */
const SAID: { key: 'newCardsPerDay' | 'timeZone' | 'theme'; is: (s: Settings) => string }[] = [
  { key: 'newCardsPerDay', is: (s) => `new cards a day: ${s.newCardsPerDay}` },
  {
    key: 'timeZone',
    is: (s) => `time zone: ${s.timeZone ?? `the server’s, ${deviceTimeZone() ?? 'UTC'}`}`,
  },
  { key: 'theme', is: (s) => `appearance: ${LOOKS_LIKE[s.theme]}` },
];
const settingLines = (s: Settings) => SAID.map(({ is }) => `- ${is(s)}`).join('\n');

/** How many lines of what it takes to undo something are in the list. The rest is with that change alone. */
const DETAILS = 3;

function changeLines(a: TokenActivityItem, all: boolean): string {
  const [summary = '', ...details] = a.summary.split('\n');
  const first = [
    `- ${minute(a.createdAt)}: ${plain(summary, 500)}`,
    a.bookTitle && quoted(a.bookTitle),
    `by ${plain(a.client ?? a.tokenName)}`,
    `change_id: ${a.id}`,
  ]
    .filter(Boolean)
    .join(' · ');
  if (!details.length) return first;
  const label = `  ${detailsLabel(a.tool)}:`;
  if (all)
    return [first, label, ...details.map((d, i) => `  ${i + 1}. ${plain(d, 1000)}`)].join('\n');
  const more = details.length - DETAILS;
  return [
    first,
    [
      label,
      details
        .slice(0, DETAILS)
        .map((d) => plain(d))
        .join('; '),
    ].join(' ') + (more > 0 ? `; and ${count(more, 'more', 'more')}, see this change alone` : ''),
  ].join('\n');
}

export function registerAccountTools(env: ToolEnv) {
  const { ctx } = env;

  fullReadTool(
    env,
    'account_overview',
    {
      title: 'Look at settings, devices and connections',
      description:
        'The user’s settings for studying and appearance, the devices they are signed in on, and the agents and scripts connected to their account. ' +
        'To change the settings, use update_settings. Signing out a device and ending a connection are only for the user, in the app; the answer says where.',
      input: z.object({}),
    },
    async () => {
      const [settings, devices, connections] = await Promise.all([
        getSettings(ctx),
        listDevices(ctx),
        listAccessTokens(ctx),
      ]);
      return [
        `Settings:\n${settingLines(settings)}`,
        [
          `Signed in on ${count(devices.length, 'device')}:`,
          ...devices.map(
            (d) =>
              `- ${quoted(d.name)} · ${d.kind === 'web' ? 'browser' : 'app'} · signed in ${day(d.signedInAt)} · last used ${day(d.lastUsedAt)}`,
          ),
          'The user can sign one out in Settings, Devices and password.',
        ].join('\n'),
        [
          `${count(connections.length, 'connection')}:`,
          ...connections.map((t) =>
            [
              `- ${quoted(t.name)}`,
              connectedBy(t.kind),
              scopeLabel(t.scope),
              t.id === env.who.tokenId
                ? 'the one you’re using'
                : t.lastUsedAt
                  ? `last used ${day(t.lastUsedAt)}${t.kind !== 'app' && t.lastClient ? ` by ${plain(t.lastClient)}` : ''}`
                  : 'not used yet',
            ].join(' · '),
          ),
          'The user can end one in Settings, Connections.',
        ].join('\n'),
      ].join('\n\n');
    },
  );

  fullReadTool(
    env,
    'list_recent_changes',
    {
      title: 'List recent changes',
      description:
        'What agents changed for the user in the last 90 days, newest first, by any of their connections: what, when, which agent, and what it takes to undo it. ' +
        'What the user did in the app isn’t in it. Use it to answer what was changed, or to undo something. ' +
        'Long ones are cut short: give change_id to see one in full.',
      input: z.object({
        change_id: z.number().int().min(1).optional().describe('Only this change, in full'),
        before: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('A change_id: the changes before it, for the next page'),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    },
    async (a) => {
      if (a.change_id) {
        const one = await getActivity(ctx, a.change_id);
        return changeLines(one, true);
      }
      const found = await listActivity(ctx, a.limit + 1, a.before);
      if (!found.length)
        return a.before
          ? 'No changes before that one.'
          : 'No agent has changed anything in the last 90 days.';
      const page = found.slice(0, a.limit);
      return [
        ...page.map((c) => changeLines(c, false)),
        found.length > page.length && `More: list_recent_changes with before: ${page.at(-1)!.id}`,
      ]
        .filter(Boolean)
        .join('\n');
    },
  );

  writeTool(
    env,
    'update_settings',
    {
      title: 'Change settings',
      description:
        'Change the user’s own settings when they ask: how many new flashcards they get a day, whose midnight starts their study day, and light or dark. ' +
        'Give only what should change. Only the user’s own account changes. The answer says how it was before, to put it back.',
      input: z.object({
        new_cards_per_day: NewCardsPerDay.optional().describe('10, 20 or 30'),
        time_zone: z
          .string()
          .max(64)
          .optional()
          .describe('Such as Europe/Paris. The study day starts at midnight there'),
        appearance: Theme.optional().describe(
          'For the web app; system follows the device. The Android app keeps its own choice',
        ),
      }),
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      const timeZone = a.time_zone === undefined ? undefined : knownTimeZone(a.time_zone);
      if (a.time_zone !== undefined && !timeZone)
        throw badRequest('This server doesn’t know that time zone. Give one such as Europe/Paris.');
      const asked: PatchSettingsRequest = {
        ...(a.new_cards_per_day ? { newCardsPerDay: a.new_cards_per_day } : {}),
        ...(timeZone ? { timeZone } : {}),
        ...(a.appearance ? { theme: a.appearance } : {}),
      };
      if (!Object.keys(asked).length)
        throw badRequest('Give at least one of new_cards_per_day, time_zone or appearance.');
      const before = await getSettings(ctx);
      const changing = SAID.filter(({ key }) => key in asked && asked[key] !== before[key]);
      if (!changing.length)
        return `It’s like that already, so nothing was changed.\n${settingLines(before)}`;
      const after = await patchSettings(
        ctx,
        Object.fromEntries(changing.map(({ key }) => [key, asked[key]])),
      );
      const was = changing.map(({ is }) => is(before)).join('; ');
      const now = changing.map(({ is }) => is(after)).join('; ');
      await noteChange(env, 'update_settings', `Changed settings to ${now} (before: ${was})`);
      return [
        `Changed to ${now}. Before: ${was}.`,
        changing.some(({ key }) => key === 'theme') &&
          'The web app shows the new appearance the next time it’s opened. The Android app keeps its own choice, in its Settings.',
      ]
        .filter(Boolean)
        .join('\n');
    },
  );
}
