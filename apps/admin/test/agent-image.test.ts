import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vite-plus/test';
import { findImage, imageName } from '../src/agent/image.js';

const root = join(import.meta.dirname, '../../..');
const env = { LANGSMITH_API_KEY: 'fake-key', LANGSMITH_WORKSPACE_ID: 'fake-workspace' };

it('has another name when something in it changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'image-'));
  try {
    const [file, skills] = [join(dir, 'Dockerfile'), join(dir, 'skills')];
    cpSync(join(root, 'apps/agent/image/Dockerfile'), file);
    cpSync(join(root, 'skills'), skills, { recursive: true });
    const name = imageName(file, skills);
    expect(name).toMatch(/^carrel-files-[0-9a-f]{12}$/);
    // (Wherever the checkout is.)
    expect(name).toBe(imageName());
    writeFileSync(join(skills, 'narrate-book/SKILL.md'), 'Another text');
    expect(imageName(file, skills)).toBe(name);
    writeFileSync(join(skills, 'narrate-book/scripts/more.py'), '');
    const more = imageName(file, skills);
    writeFileSync(file, 'FROM scratch');
    expect(new Set([name, more, imageName(file, skills)]).size).toBe(3);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

it('is only used when it’s ready', async () => {
  const name = imageName();
  const find = (status: number, snapshots: object[] = []) => {
    const ask = async (url: unknown) => {
      expect(String(url)).toContain(`/v2/sandboxes/snapshots?name_contains=${name}`);
      return Response.json({ snapshots }, { status });
    };
    return findImage(env, ask as typeof fetch);
  };
  expect(await find(200, [{ id: 'it', name, status: 'ready' }])).toBe('it');
  expect(await find(200, [{ id: 'it', name, status: 'building' }])).toBeUndefined();
  expect(await find(200, [{ id: 'it', name: `${name}-2`, status: 'ready' }])).toBeUndefined();
  expect(await find(200)).toBeUndefined();
  await expect(find(403)).rejects.toThrow('403');
});
