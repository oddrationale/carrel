/**
 * Whether the texts people see keep to the rules in AGENTS.md:
 *
 *   mise run check:texts               part of `mise run check`
 *   mise run check:texts -- --changed  what this branch changed, before and after, for the pull request
 *   mise run check:texts -- --all      every text
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { type AppText, appTexts, isForPeople, textsIn } from './find.ts';
import { problems } from './rules.ts';

const root = join(import.meta.dirname, '../../../..');
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });

/** Without what is in both, as often as it is in both */
const without = (some: string[], others: string[]) => {
  const left = [...others];
  return some.filter((t) => {
    const at = left.indexOf(t);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
};

function changed(now: AppText[]): string {
  const base = git('merge-base', 'origin/main', 'HEAD').trim();
  const files = git('diff', '--name-only', '--no-renames', base).split('\n');
  const added = now.map((t) => t.file).filter((f) => !files.includes(f));
  const old = new Set(git('ls-tree', '-r', '--name-only', base).split('\n'));
  return [...files, ...new Set(added.filter((f) => !old.has(f)))]
    .filter(isForPeople)
    .flatMap((file) => {
      const was = old.has(file) ? textsIn(file, git('show', `${base}:${file}`)) : [];
      const [a, b] = [
        was.map((t) => t.text),
        now.filter((t) => t.file === file).map((t) => t.text),
      ];
      const lines = [...without(a, b).map((t) => `- ${t}`), ...without(b, a).map((t) => `+ ${t}`)];
      return lines.length ? [`# ${file}`, ...lines, ''] : [];
    })
    .join('\n');
}

const texts = appTexts(root);
if (process.argv.includes('--all'))
  for (const t of texts) console.log(`${t.file}:${t.line}  ${t.text}`);
else if (process.argv.includes('--changed')) console.log(changed(texts) || 'No text changed.');
else {
  const wrong = problems(texts);
  if (wrong.length) {
    console.error(`${wrong.join('\n')}\n\nThe rules: "Text people see" in AGENTS.md.`);
    process.exit(1);
  }
  console.log(`${texts.length} texts keep to the rules.`);
}
