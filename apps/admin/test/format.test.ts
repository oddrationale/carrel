import { describe, expect, it } from 'vite-plus/test';
import type { BookDetail, Job } from '@carrel/client';
import {
  formatBook,
  formatJob,
  formatJobs,
  formatMinutes,
  formatSpending,
  unitPrice,
} from '../src/format.js';

describe('unitPrice', () => {
  it('keeps small prices precise', () => {
    expect(unitPrice(0.015)).toBe('$0.015');
    expect(unitPrice(0.04)).toBe('$0.04');
    expect(unitPrice(0.00012345)).toBe('$0.0001');
  });
});

const job = (over: Partial<Job> = {}): Job => ({
  id: 'd827e7ea-0000-4000-8000-000000000001',
  kind: 'narration',
  status: 'running',
  label: 'Narrating The Thousand Worlds',
  createdAt: '2026-12-20T20:17:00.000Z',
  ...over,
});

describe('formatJob', () => {
  it('shows progress, spending against the ceiling and time left', () => {
    expect(
      formatJob(job({ progress: 0.666, spentUsd: 72.674, ceilingUsd: 123, minutesLeft: 152 })),
    ).toBe(
      'd827e7ea  narration  running  66%  $72.67 of $123.00  about 2 h 32 min left  Narrating The Thousand Worlds',
    );
  });

  it('explains why a job paused', () => {
    const text = formatJob(
      job({ status: 'paused', pauseReason: 'ceiling', suggestedCeilingUsd: 140, minutesLeft: 30 }),
    );
    expect(text).toContain(
      'paused: reached its ceiling (a ceiling of $140.00 would let it finish)',
    );
    expect(text).not.toContain('left');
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

describe('formatSpending', () => {
  it('lists the month and running jobs', () => {
    expect(
      formatSpending({
        monthUsd: 80.5,
        limitUsd: 1000,
        leftUsd: 919.5,
        running: [{ jobId: 'd827e7ea-aaaa', spentUsd: 72.67, ceilingUsd: 123 }],
      }),
    ).toBe(
      'This month:  $80.50 of $1000.00 ($919.50 left)\nRunning job d827e7ea: $72.67 of $123.00',
    );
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
        '  d827e7ea  narration  running  50%  Narrating The Thousand Worlds',
      ].join('\n'),
    );
  });
});
