import { describe, expect, it } from 'vite-plus/test';
import type { BookDetail, Job } from '@carrel/client';
import { formatBook, formatJob, formatJobs, formatMinutes } from '../src/format.js';

const job = (over: Partial<Job> = {}): Job => ({
  id: 'd827e7ea-0000-4000-8000-000000000001',
  kind: 'import',
  status: 'running',
  label: 'Adding an audiobook to The Thousand Worlds',
  createdAt: '2026-12-20T20:17:00.000Z',
  ...over,
});

describe('formatJob', () => {
  it('shows progress and what it does', () => {
    expect(formatJob(job({ progress: 0.666 }))).toBe(
      'd827e7ea  import  running  66%  Adding an audiobook to The Thousand Worlds',
    );
  });

  it('says when nothing is running', () => {
    expect(formatJobs([], true)).toBe('No active jobs.');
  });
});

describe('formatMinutes', () => {
  it('rounds to minutes and hours', () => {
    expect(formatMinutes(0.4)).toBe('0 min');
    expect(formatMinutes(59.6)).toBe('1 h');
    expect(formatMinutes(150)).toBe('2 h 30 min');
  });
});

describe('formatBook', () => {
  it('lists editions, the read-along pairing and active jobs', () => {
    const book = {
      id: 'b0000000-0000-4000-8000-000000000000',
      title: 'Moby-Dick',
      authors: [{ id: 'a1', name: 'Herman Melville' }],
      editions: [
        { id: 'e1111111-x', kind: 'ebook', format: 'epub', narrators: [] },
        {
          id: 'e2222222-x',
          kind: 'audiobook',
          format: 'mp3',
          narrators: [],
          durationMs: 90 * 60_000,
          narration: {
            provider: 'elevenlabs',
            model: 'elevenlabs/eleven-v4-turbo',
            voice: 'george',
            voiceName: 'George',
          },
        },
      ],
      readAlong: {
        audioEditionId: 'e2222222-x',
        ebookEditionId: 'e1111111-x',
        granularity: 'phrase',
        coverage: 0.987,
      },
      jobs: [job({ progress: 0.5 })],
    } as unknown as BookDetail;
    expect(formatBook(book)).toBe(
      [
        'Moby-Dick · Herman Melville',
        'id b0000000-0000-4000-8000-000000000000',
        'Editions:',
        '  e1111111  ebook  epub',
        '  e2222222  audiobook  mp3  1 h 30 min  AI narration · George (elevenlabs/eleven-v4-turbo)',
        'Read-along: e2222222 follows e1111111, phrase sync, 99% of the text',
        'Active jobs:',
        '  d827e7ea  import  running  50%  Adding an audiobook to The Thousand Worlds',
      ].join('\n'),
    );
  });
});
