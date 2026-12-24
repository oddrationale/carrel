import path from 'node:path';
import { defineConfig } from 'vite-plus';
import { BaseSequencer, type TestSpecification } from 'vite-plus/test/node';
import { inParts, slowestFirst } from './test/parts.js';

/** Even parts for `--shard`, and in each the slowest files first (test/parts.ts). */
class ByTime extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    // (Not the whole path: that may be another on each runner.)
    const nameOf = (f: TestSpecification) => path.relative(import.meta.dirname, f.moduleId);
    const mine = new Set(inParts(files.map(nameOf), count)[index - 1]);
    return files.filter((f) => mine.has(nameOf(f)));
  }
  override async sort(files: TestSpecification[]) {
    return (await super.sort(files)).sort((a, b) => slowestFirst(a.moduleId, b.moduleId));
  }
}

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    pool: 'forks',
    sequence: { sequencer: ByTime },
  },
});
