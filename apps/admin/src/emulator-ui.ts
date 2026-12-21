/**
 * Drives the Android app on a running emulator or device over adb, for manual and agent testing.
 *
 *   mise run emulator:ui -- texts              list the text and labels on screen
 *   mise run emulator:ui -- tap "Library"      tap the element with that text or label
 *   mise run emulator:ui -- tap "Play" --last  tap the last match instead of the first
 *   mise run emulator:ui -- type "moby dick"   type into the focused field
 *   mise run emulator:ui -- clear              clear the focused field
 *   mise run emulator:ui -- shot out.png       save a screenshot
 *
 * Start the emulator first with `mise run emulator`.
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface UiNode {
  text: string;
  desc: string;
  /** [left, top, right, bottom] */
  bounds: [number, number, number, number];
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code =
        e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

/** Parses the XML that `uiautomator dump` writes into a flat list of nodes. */
export function parseUiDump(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  for (const m of xml.matchAll(/<node\b([^>]*?)\/?>/g)) {
    const attrs: Record<string, string> = {};
    for (const a of m[1]!.matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1]!] = decode(a[2]!);
    const nums = (attrs.bounds ?? '').match(/-?\d+/g)?.map(Number) ?? [];
    if (nums.length !== 4) continue;
    nodes.push({
      text: attrs.text ?? '',
      desc: attrs['content-desc'] ?? '',
      bounds: nums as UiNode['bounds'],
    });
  }
  return nodes;
}

/**
 * Finds a node whose text or content description equals `target`. Long targets (over 8 characters)
 * also match as a substring of the text, so a heading can be tapped by part of it.
 */
export function findNode(nodes: UiNode[], target: string, last = false): UiNode | undefined {
  const hits = nodes.filter(
    (n) => n.text === target || n.desc === target || (target.length > 8 && n.text.includes(target)),
  );
  return last ? hits.at(-1) : hits[0];
}

export function center(n: UiNode): [number, number] {
  const [l, t, r, b] = n.bounds;
  return [Math.round((l + r) / 2), Math.round((t + b) / 2)];
}

/** Every visible text or label, in screen order. */
export function screenTexts(nodes: UiNode[]): string[] {
  return nodes.map((n) => n.text || n.desc).filter(Boolean);
}

/** `adb shell input text` needs spaces as %s and shell characters escaped. */
export function adbText(s: string): string {
  return s.replace(/([\\'"`$&|;<>()*?!#~])/g, '\\$1').replace(/ /g, '%s');
}

function adbPath(): string {
  const home = process.env.ANDROID_HOME;
  return home ? join(home, 'platform-tools', 'adb') : 'adb';
}

function adb(args: string[]): Buffer {
  const r = spawnSync(adbPath(), args, { maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`Can't run adb: ${r.error.message}. Run through mise.`);
  if (r.status !== 0) {
    throw new Error(`adb ${args.join(' ')} failed: ${r.stderr.toString().trim() || r.status}`);
  }
  return r.stdout;
}

function dump(): UiNode[] {
  adb(['shell', 'uiautomator', 'dump', '/sdcard/carrel-ui.xml']);
  return parseUiDump(adb(['exec-out', 'cat', '/sdcard/carrel-ui.xml']).toString('utf8'));
}

function main(argv: string[]): number {
  const [cmd, arg, ...rest] = argv;
  switch (cmd) {
    case 'texts':
      console.log(screenTexts(dump()).join('\n'));
      return 0;
    case 'tap': {
      if (!arg) break;
      const node = findNode(dump(), arg, rest.includes('--last'));
      if (!node) {
        console.error(`Nothing on screen matches "${arg}".`);
        return 1;
      }
      const [x, y] = center(node);
      adb(['shell', 'input', 'tap', String(x), String(y)]);
      console.log(`Tapped "${arg}" at ${x},${y}`);
      return 0;
    }
    case 'type':
      if (arg === undefined) break;
      adb(['shell', 'input', 'text', adbText(arg)]);
      return 0;
    case 'clear':
      // Move to the end of the field, then delete backwards.
      adb(['shell', 'input', 'keyevent', 'KEYCODE_MOVE_END']);
      adb(['shell', 'input', 'keyevent', ...Array<string>(80).fill('KEYCODE_DEL')]);
      return 0;
    case 'shot':
      if (!arg) break;
      writeFileSync(arg, adb(['exec-out', 'screencap', '-p']));
      console.log(`Saved ${arg}`);
      return 0;
  }
  console.error(
    'Usage: mise run emulator:ui -- texts | tap <text> [--last] | type <text> | clear | shot <file.png>',
  );
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
