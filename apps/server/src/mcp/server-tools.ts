/**
 * For whoever runs the server: the people on it, and the folders it looks for new books in.
 * Inviting people, bringing them back and helping them sign in stay with the person, in the app.
 */
import { z } from 'zod';
import type { PersonOnServer, Source } from '@carrel/shared';
import type { Check } from '../services/context.js';
import { KEPT_DAYS, listPeople, removePerson } from '../services/people.js';
import {
  addSource,
  browse,
  deleteSource,
  getSource,
  listSources,
  requestScan,
  resolveSourcePath,
} from '../services/sources.js';
import { notFound } from '../lib/http.js';
import { agreedCode, mustAgree } from './agree.js';
import {
  noteChange,
  ownerReadTool,
  ownerTool,
  REPLACES,
  startedWork,
  type ToolEnv,
} from './env.js';
import { count, fileSize, inQuotes, plain, quoted } from './format.js';
import { uuid } from './read-tools.js';

const day = (iso: string) => iso.slice(0, 10);

/** What someone is called, with their address only when someone else is called the same. */
const nameOf = (p: PersonOnServer, all: PersonOnServer[]): string =>
  all.some((x) => x.id !== p.id && inQuotes(x.name) === inQuotes(p.name))
    ? `${quoted(p.name)} (${plain(p.email)})`
    : quoted(p.name);

/** A path in full, unlike a name: it says which folder. */
const MOST_PATH = 4096;
const pathInQuotes = (p: string) => plain(p, MOST_PATH).replace(/[“”„‟"]/g, "'");
const folder = (rel: string) =>
  rel === '.' ? 'the whole sources folder' : `“${pathInQuotes(rel)}”`;

function sourceLine(s: Source, me: string): string {
  const theirs = s.person && s.person.id !== me;
  return [
    `- ${quoted(s.label)}`,
    folder(s.path),
    `${count(s.bookCount, 'book')}${theirs ? ` for ${quoted(s.person!.name)}` : ''}`,
    s.person?.removed && 'paused, because they were removed',
    s.status === 'scanning' && 'being scanned now',
    s.lastScanAt ? `last checked ${day(s.lastScanAt)}` : 'not checked yet',
    s.status === 'error' && s.error && `problem: ${plain(s.error, 500)}`,
    `source_id: ${s.id}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function registerServerTools(env: ToolEnv) {
  const { ctx } = env;
  const me = ctx.viewer.userId;

  // ---------------------------------------------------------------- people
  ownerReadTool(
    env,
    'list_people',
    {
      title: 'List the people on this server',
      description:
        'Who has an account on this server, which the user runs: when they were last here, how much they keep, and who was removed. ' +
        'Inviting someone, bringing someone back and helping them sign in are only for the user, in the app: Settings, People.',
      input: z.object({}),
    },
    async () => {
      const all = await listPeople(ctx);
      const here = all.filter((p) => !p.removedAt);
      const gone = all.filter((p) => p.removedAt);
      return [
        `${here.length === 1 ? '1 person' : `${here.length} people`}:`,
        ...here.map((p) =>
          [
            `- ${nameOf(p, all)}`,
            p.id === me && 'the user, who runs this server',
            p.lastSeenAt ? `last here ${day(p.lastSeenAt)}` : 'signed in nowhere',
            fileSize(p.sizeBytes),
            `person_id: ${p.id}`,
          ]
            .filter(Boolean)
            .join(' · '),
        ),
        ...(gone.length ? ['Removed:'] : []),
        ...gone.map(
          (p) =>
            `- ${nameOf(p, all)} · ${
              new Date(p.keptUntil!) > new Date()
                ? `the user can bring them back until ${day(p.keptUntil!)}, in Settings, People`
                : 'too late to bring them back'
            }`,
        ),
      ].join('\n');
    },
  );

  ownerTool(
    env,
    'remove_person',
    {
      title: 'Remove someone from this server',
      description:
        `Remove someone’s access to this server. They are signed out at once, and ${KEPT_DAYS} days later what is only theirs is deleted for good. ` +
        'First tell the user who it is and what happens to their things, and wait for their yes. ' +
        `Until then the user can undo it in the app (Settings, People); no tool can.`,
      input: z.object({
        person_id: uuid.describe('A person_id from list_people'),
        code: agreedCode,
      }),
      annotations: { ...REPLACES, idempotentHint: true },
      asksEveryTime: true,
    },
    async (a) => {
      let name = '';
      const check: Check = async (now) => {
        const all = await listPeople(now);
        const p = all.find((x) => x.id === a.person_id);
        if (!p) throw notFound('Nobody here has that id.');
        name = nameOf(p, all);
        const folders = (await listSources(now)).filter((s) => s.person?.id === p.id);
        mustAgree(env, 'remove_person', a.code, {
          about: [p.id, folders.map((s) => s.id)],
          words: [
            `${name} is removed from this server. They’re signed out and their agents are disconnected at once. Waiting imports are cancelled. Downloads stay on their devices.`,
            folders.length > 0 &&
              `Carrel stops looking for new books for them in ${folders.map((s) => quoted(s.label)).join(', ')}.`,
            `You have ${KEPT_DAYS} days to bring them back, in Settings, People. They’ll need to sign in and connect their agents again.`,
            'After that, their account, private books, places, notes and cards are deleted for good. Books they shared stay shared and become yours. Files in source folders and copies in backups stay where they are.',
          ],
        });
      };
      await removePerson(ctx, a.person_id, check);
      // (Then there was nothing to ask.)
      if (!name) return 'They were removed already. See list_people.';
      const p = (await listPeople(ctx)).find((x) => x.id === a.person_id);
      const back = `bring them back in Settings, People${p?.keptUntil ? `, until ${day(p.keptUntil)}` : ''}`;
      await noteChange(
        env,
        'remove_person',
        `Removed ${name} from this server. To undo it, ${back}`,
      );
      return `Removed ${name}. To undo it, the user can ${back}.`;
    },
  );

  // ---------------------------------------------------------------- source folders
  ownerReadTool(
    env,
    'list_source_folders',
    {
      title: 'List the source folders',
      description:
        'The folders on the server that Carrel looks for new books in, and whose library those go to. ' +
        'With look_in it lists the folders there instead, to choose one for add_source_folder.',
      input: z.object({
        look_in: z
          .string()
          .max(MOST_PATH)
          .optional()
          .describe('A path from this tool, or . for the top of the server’s sources folder'),
      }),
    },
    async (a) => {
      if (a.look_in === undefined) {
        const all = await listSources(ctx);
        return all.length
          ? [`${count(all.length, 'folder')}:`, ...all.map((s) => sourceLine(s, me))].join('\n')
          : 'Carrel looks in no folders yet. Use look_in: . to see which there are.';
      }
      const { dirs, path } = await browse(ctx, a.look_in);
      const MOST = 200;
      return [
        `In ${folder(path)}: ${count(dirs.length, 'folder')}`,
        ...dirs
          .slice(0, MOST)
          .map(
            (d) =>
              `- ${folder(d)}${pathInQuotes(d) === d ? '' : ' (its name isn’t exactly this; add it in the app)'}`,
          ),
        dirs.length > MOST && `and ${dirs.length - MOST} more`,
      ]
        .filter(Boolean)
        .join('\n');
    },
  );

  ownerTool(
    env,
    'add_source_folder',
    {
      title: 'Watch a source folder',
      description:
        'Have Carrel look in a folder on the server, now and from now on, and copy the books in it into the user’s library, or someone else’s here. The files there are left alone. ' +
        'It asks the user first: that can be many books, and some may join a book that everyone sees. ' +
        'To undo it, use remove_source_folder; books that were added by then stay until they’re removed themselves. To add only some files, use add_book.',
      input: z.object({
        path: z
          .string()
          .min(1)
          .max(MOST_PATH)
          .describe(
            'From list_source_folders with look_in. It’s inside the server’s sources folder',
          ),
        name: z.string().trim().max(200).optional().describe('The folder’s own when left out'),
        person_id: uuid
          .optional()
          .describe(
            'Whose library its books go to, from list_people. The user’s own when left out',
          ),
        code: agreedCode,
      }),
      // More books come by themselves from then on, also into books that are there.
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a, sctx) => {
      const { rel } = await resolveSourcePath(ctx.config.sourcesDir, a.path);
      const whose = a.person_id ?? me;
      const mine = whose === me;
      const check: Check = async (now) => {
        const all = await listPeople(now);
        const p = all.find((x) => x.id === whose)!;
        const library = mine ? 'your library' : `the library of ${nameOf(p, all)}`;
        mustAgree(env, 'add_source_folder', a.code, {
          about: [rel, whose],
          words: [
            `Carrel looks for books in ${folder(rel)}, now and from now on, and copies them into ${library}. The files there are left alone.`,
            `If ${mine ? 'you share a book' : 'they share a book'} that is also in the folder, the file joins it, and everyone on this server can see and download it.`,
            'You can stop it later. Books that were added by then stay until they’re removed one by one.',
          ],
        });
      };
      const s = await addSource(
        ctx,
        { path: a.path, personId: whose, ...(a.name ? { label: a.name } : {}) },
        check,
      );
      const to = mine ? '' : ` for ${quoted(s.person!.name)}`;
      const did = `Watching the folder ${quoted(s.label)}${to}`;
      await noteChange(
        env,
        'add_source_folder',
        `Started watching the folder ${quoted(s.label)} (${folder(s.path)})${to}`,
      );
      const job = await requestScan(ctx, s.id).catch(() => null);
      if (!job) return `${did}. source_id: ${s.id}`;
      return startedWork(
        env,
        sctx,
        job.id,
        `${did} (source_id: ${s.id}), and looking for books in it`,
      );
    },
  );

  ownerTool(
    env,
    'remove_source_folder',
    {
      title: 'Stop watching a source folder',
      description:
        'Have Carrel stop looking for new books in a folder. Nothing is deleted: the files there and the books that came from it stay. ' +
        'When its books go to someone else, it asks the user first. To undo it, use add_source_folder with the same path.',
      input: z.object({
        source_id: uuid.describe('A source_id from list_source_folders'),
        code: agreedCode,
      }),
      // (Again, it says there is no such folder.)
      annotations: { ...REPLACES, idempotentHint: true },
    },
    async (a) => {
      let s!: Source;
      await deleteSource(ctx, a.source_id, async (now) => {
        s = await getSource(now, a.source_id);
        if (s.person!.id === me) return;
        mustAgree(env, 'remove_source_folder', a.code, {
          about: [s.id, s.person],
          words: [
            `Carrel stops looking for new books in ${quoted(s.label)} (${folder(s.path)}), which go to ${quoted(s.person!.name)}. Books already in their library stay there.`,
            'To undo it, add the folder again.',
          ],
        });
      });
      const did = `Stopped watching the folder ${quoted(s.label)} (${folder(s.path)})${
        s.person!.id === me ? '' : `, whose books went to ${quoted(s.person!.name)}`
      }`;
      await noteChange(env, 'remove_source_folder', did);
      return `${did}. Books already in the library stay there.`;
    },
  );
}
