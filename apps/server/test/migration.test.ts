/**
 * Migrations 0003 (library model) and 0005 (no narration job). Migration 0003 on data from before it: narrated editions get provenance (voice,
 * model, cost, the ebook they were read from), imported ones { madeBy: import }, and read-along
 * alignments become read_along derived content with the same spans.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';

let admin: postgres.Sql;
let sql: postgres.Sql;
let dbName = '';
const dir = loadConfig({}).migrationsDir;

async function apply(file: string) {
  const text = readFileSync(path.join(dir, file), 'utf8');
  for (const stmt of text.split('--> statement-breakpoint'))
    if (stmt.trim()) await sql.unsafe(stmt);
}

beforeAll(async () => {
  const base = inject('dbUrl');
  dbName = `carrel_migration_${process.pid}`;
  admin = postgres(base, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${dbName}`);
  await admin.unsafe(`create database ${dbName}`);
  sql = postgres(base.replace(/\/[^/?]+(\?|$)/, `/${dbName}$1`), { max: 1, onnotice: () => {} });
});

afterAll(async () => {
  await sql?.end();
  if (admin) {
    await admin.unsafe(`drop database if exists ${dbName}`).catch(() => {});
    await admin.end();
  }
});

describe('migrations 0003 and 0005', () => {
  it('moves alignments into derived content and records provenance', async () => {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    await sql`create extension if not exists pg_trgm`;
    await sql`create extension if not exists unaccent`;
    for (const f of files.filter((x) => x < '0003')) await apply(f);

    const [book] = await sql<{ id: string }[]>`
      insert into books (title, sort_title, norm_title, folder, cover_color) values ('Alice', 'Alice', 'alice', 'A/Alice', '#333')
      returning id`;
    const [ebook] = await sql<{ id: string }[]>`
      insert into editions (book_id, kind, format, title, content_hash) values (${book!.id}, 'ebook', 'epub', 'Alice', 'h1')
      returning id`;
    const narration = {
      provider: 'elevenlabs',
      model: 'elevenlabs/eleven-v4',
      voice: 'sarah',
      voiceName: 'Sarah',
    };
    const [audio] = await sql<{ id: string }[]>`
      insert into editions (book_id, kind, format, title, content_hash, narration)
      values (${book!.id}, 'audiobook', 'm4b', 'AI narration · Sarah', 'h2', ${sql.json(narration)}) returning id`;
    const [job] = await sql<{ id: string }[]>`
      insert into jobs (kind, status, label, book_id, spent_usd, payload)
      values ('narration', 'done', 'Audiobook ready', ${book!.id}, 2.5, ${sql.json({ editionId: audio!.id })}) returning id`;
    await sql`
      insert into cost_estimates (kind, book_id, ebook_edition_id, model, voice, characters, chapters, cost_usd, ceiling_usd, minutes, job_id)
      values ('narration', ${book!.id}, ${ebook!.id}, 'elevenlabs/eleven-v4', 'sarah', 1000, 2, 2, 3, 5, ${job!.id})`;
    const [al] = await sql<{ id: string }[]>`
      insert into alignments (audio_edition_id, ebook_edition_id, granularity, coverage)
      values (${audio!.id}, ${ebook!.id}, 'phrase', 0.75) returning id`;
    await sql`
      insert into alignment_spans (alignment_id, seq, href, para, start_char, end_char, start_ms, end_ms) values
        (${al!.id}, 1, 'c1.xhtml', 0, 10, 20, 900, 1500),
        (${al!.id}, 0, 'c1.xhtml', 0, 0, 9, 0, 900),
        (${al!.id}, 2, 'c1.xhtml', 1, null, null, 1500, 4000)`;

    await apply('0003_library_model.sql');

    const eds = await sql<
      { id: string; provenance: any; source_edition_id: string | null; version: number }[]
    >`
      select id, provenance, source_edition_id, version from editions`;
    const a = eds.find((e) => e.id === audio!.id)!;
    expect(a.provenance).toEqual({
      madeBy: 'librarian',
      service: 'openrouter',
      ...narration,
      costUsd: 2.5,
    });
    expect(a.source_edition_id).toBe(ebook!.id);
    expect(eds.find((e) => e.id === ebook!.id)!.provenance).toEqual({ madeBy: 'import' });
    expect(eds.every((e) => e.version === 1)).toBe(true);

    const [item] = await sql<any[]>`select * from derived_items`;
    expect(item).toMatchObject({
      id: al!.id,
      book_id: book!.id,
      kind: 'read_along',
      scope: { editionId: audio!.id },
      sources: [audio!.id, ebook!.id],
    });
    const [v] = await sql<any[]>`select * from derived_versions where item_id = ${al!.id}`;
    expect(v).toMatchObject({
      version: 1,
      format: 'json',
      meta: { granularity: 'phrase', coverage: 0.75, spans: 3 },
    });
    expect(v.provenance.voiceName).toBe('Sarah');
    expect(JSON.parse(v.body)).toEqual({
      granularity: 'phrase',
      coverage: 0.75,
      spans: [
        { href: 'c1.xhtml', para: 0, start: 0, end: 9, startMs: 0, endMs: 900 },
        { href: 'c1.xhtml', para: 0, start: 10, end: 20, startMs: 900, endMs: 1500 },
        { href: 'c1.xhtml', para: 1, startMs: 1500, endMs: 4000 },
      ],
    });
    const [gone] = await sql`select to_regclass('alignments') as t`;
    expect(gone!.t).toBeNull();

    // 0005 removes the narration job; the edition, its read-along and the spending stay.
    await apply(files.find((f) => f.startsWith('0004'))!);
    await sql`insert into ai_usage (kind, job_id, model, cost_usd) values ('narration', ${job!.id}, 'm', 2.5)`;
    await sql`insert into jobs (kind, status, label, book_id) values ('narration', 'paused', 'x', ${book!.id})`;
    await sql`create schema langgraph`;
    await sql`create table langgraph.checkpoints (thread_id text)`;
    await apply(files.find((f) => f.startsWith('0005'))!);
    const jobs = await sql`select status, spent_usd from jobs order by spent_usd desc`;
    expect(jobs.map((j) => [j.status, j.spent_usd])).toEqual([
      ['done', 2.5],
      ['cancelled', 0],
    ]);
    const [left] = await sql`
      select to_regclass('cost_estimates') as a, to_regclass('langgraph.checkpoints') as b,
        (select count(*)::int from ai_usage) as usage, (select count(*)::int from derived_items) as items`;
    expect(left).toEqual({ a: null, b: null, usage: 1, items: 1 });
  });
});
