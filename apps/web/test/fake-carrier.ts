import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Carried, Carrier, Entry } from '../../mobile/src/offline/carrier';

/**
 * Android's download job, as far as JavaScript can tell: it stays when the app is ended, and fetches only when the
 * test says `work`. What the real one does with a file is tested in apps/mobile/modules/carrel-downloads.
 */
export interface FakeCarrier extends Carrier {
  log: string[];
  /** What `add` answers. */
  answer: ReturnType<Carrier['add']>;
  isRunning: boolean;
  isWaiting: boolean;
  onWifi: boolean;
  /** Its VPN uses mobile data as well. */
  mixed: boolean;
  /** The sign-in it holds. */
  headers: Record<string, string> | null;
  entries(): Entry[];
  /** Android has ended the app. This goes on. */
  appEnds(): void;
  /** Fetches the first file that is missing, or only so many characters of it. */
  work(most?: number): void;
  fail(id: string, why: string): void;
}

export function fakeCarrier(files: Map<string, string>): FakeCarrier {
  let whose = '';
  let entries: Entry[] = [];
  let listeners = new Set<() => void>();
  const results: Carried['results'] = {};
  /** By person: this stays when the sign-in goes. */
  const cancelled = new Map<string, Set<string>>();
  const theirs = () => cancelled.get(whose.split(' ')[0]!) ?? new Set<string>();
  const tell = () => listeners.forEach((l) => l());
  const fake: FakeCarrier = {
    log: [],
    answer: 'yes',
    isRunning: false,
    isWaiting: false,
    wifiOnly: false,
    onWifi: true,
    isOnWifi: () => fake.onWifi && !fake.mixed,
    mixed: false,
    isMixed: () => fake.mixed,
    headers: null,
    entries: () => entries,
    open(person, server, headers) {
      if (whose !== `${person} ${server}`) fake.clear();
      whose = `${person} ${server}`;
      if (entries.length) fake.headers = headers;
    },
    add(entry, headers) {
      fake.log.push(`add ${entry.id}`);
      if (fake.answer !== 'yes') return fake.answer;
      entries = [...entries.filter((e) => e.id !== entry.id), entry];
      delete results[entry.id];
      theirs().delete(entry.id);
      fake.headers = headers;
      return 'yes';
    },
    remove(id) {
      fake.log.push(`remove ${id}`);
      entries = entries.filter((e) => e.id !== id);
      delete results[id];
      theirs().delete(id);
      if (!entries.length) fake.headers = null;
    },
    clear() {
      fake.log.push('clear');
      entries = [];
      for (const id of Object.keys(results)) delete results[id];
      fake.headers = null;
      whose = '';
    },
    forget: (person) => void cancelled.delete(person),
    wake: () => void fake.log.push('wake'),
    state: () => ({
      ids: entries.map((e) => e.id),
      isRunning: fake.isRunning,
      isWaiting: fake.isWaiting,
      results: {
        ...results,
        ...Object.fromEntries([...theirs()].map((id) => [id, 'cancelled'])),
      },
    }),
    heard(id) {
      delete results[id];
      theirs().delete(id);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    appEnds: () => void (listeners = new Set()),
    work(most = Infinity) {
      fake.isRunning = true;
      const entry = entries[0]!;
      const item = entry.items.find((i) => !existsSync(fileURLToPath(i.path)))!;
      const [part, path] = [fileURLToPath(item.part), fileURLToPath(item.path)];
      mkdirSync(dirname(part), { recursive: true });
      const from = existsSync(part) ? statSync(part).size : 0;
      const text = files.get(item.url.split('/').at(-1)!)!;
      if (!from) writeFileSync(part, '');
      appendFileSync(part, text.slice(from, from + most));
      if (from + most >= text.length) {
        const sum = createHash('sha256').update(text).digest('hex');
        if (!sum.startsWith(item.tag)) throw new Error('Not the version that was asked for.');
        renameSync(part, path);
      }
      if (entry.items.every((i) => existsSync(fileURLToPath(i.path)))) entries = entries.slice(1);
      if (!entries.length) [fake.isRunning, fake.headers] = [false, null];
      tell();
    },
    fail(id: string, why: string) {
      entries = entries.filter((e) => e.id !== id);
      if (why === 'cancelled') {
        const person = whose.split(' ')[0]!;
        cancelled.set(person, theirs().add(id));
      } else results[id] = why;
      tell();
    },
  };
  return fake;
}
