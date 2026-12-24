import { defineConfig } from 'vite-plus';
import { BaseSequencer, type TestSpecification } from 'vite-plus/test/node';

// The slowest files, slowest first. They start before the rest, so none of them is left running alone at
// the end. A file that isn't here, or isn't here any more, only loses its head start.
const SLOWEST = [
  'access-added-bucket',
  'access-added',
  'access-added-files',
  'leaving',
  'access-own',
  'access-three',
  'sign-in',
  'sharing',
  'email-sign-in',
  'access',
  'narrate-skill',
];

/** Sharding (`--shard`) is as Vitest has it: this only orders the files each run has. */
class SlowestFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const rank = (f: TestSpecification) => {
      const i = SLOWEST.findIndex((name) => f.moduleId.endsWith(`/${name}.test.ts`));
      return i === -1 ? SLOWEST.length : i;
    };
    return (await super.sort(files)).sort((a, b) => rank(a) - rank(b));
  }
}

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    pool: 'forks',
    sequence: { sequencer: SlowestFirst },
  },
});
