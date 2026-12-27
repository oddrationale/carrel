import { describe, expect, it } from 'vite-plus/test';
import { scopeDetail, scopeLabel } from '@carrel/shared';

describe('what people approve', () => {
  it('says that Full access deletes and shares', () => {
    expect(scopeLabel('write')).toBe('Full access');
    for (const runsServer of [true, false]) {
      const words = scopeDetail('write', runsServer);
      expect(words).toContain('delete and share your books');
      // Only people do these, in the app.
      expect(words).not.toMatch(/settings|add folders/);
    }
  });

  it('tells only whoever runs the server about its folders and backups', () => {
    expect(scopeDetail('write', true)).toMatch(/Scan folders and make backups/);
    expect(scopeDetail('write', false)).not.toMatch(/server|folders|backups/);
  });

  it('says that Read only changes nothing', () => {
    expect(scopeLabel('read')).toBe('Read only');
    expect(scopeDetail('read', true)).toBe('Read your books, notes and cards.');
  });
});
