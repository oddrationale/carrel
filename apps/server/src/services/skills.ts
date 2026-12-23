/**
 * Carrel's skills: folders with a SKILL.md that tell an agent how to do a piece of work with the MCP
 * tools (make flashcards, write chapter notes). They live in the repo's `skills/` folder and reach
 * agents three ways: over MCP (skills extension), as MCP resources, and as a zip to unpack.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { zipSync } from 'fflate';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import type { SkillInfo } from '@carrel/shared';
import type { AppCtx } from './context.js';
import { log } from '../lib/log.js';

const catalogs = new Map<string, Promise<SkillCatalog | null>>();

/** The skill catalog, loaded once (skills only change with a new version of Carrel). */
export function skillCatalog(app: AppCtx): Promise<SkillCatalog | null> {
  const dir = app.config.skillsDir;
  if (!dir || !existsSync(dir)) return Promise.resolve(null);
  let c = catalogs.get(dir);
  if (!c) {
    c = loadSkills(dir, {
      onWarning: (w) => log.warn('skill problem', { path: w.path, message: w.message }),
    }).catch((e) => {
      log.error('could not load skills', { dir, error: String(e) });
      return null;
    });
    catalogs.set(dir, c);
  }
  return c;
}

export async function listSkills(app: AppCtx): Promise<SkillInfo[]> {
  const cat = await skillCatalog(app);
  return (cat?.entries ?? []).map((s) => ({
    name: s.frontmatter.name,
    description: s.frontmatter.description,
  }));
}

export async function skillsZip(app: AppCtx): Promise<Uint8Array<ArrayBuffer>> {
  const files: Record<string, Uint8Array> = {};
  const root = app.config.skillsDir;
  if (root && existsSync(root)) {
    for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const abs = path.join(e.parentPath, e.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      // Only what is inside a skill folder; not a README beside them.
      if (rel.includes('/')) files[rel] = new Uint8Array(await readFile(abs));
    }
  }
  return zipSync(files) as Uint8Array<ArrayBuffer>;
}
