import { describe, expect, it } from 'vite-plus/test';
import { scopeDetail, scopeLabel } from '@carrel/shared';

describe('what people approve', () => {
  it('says that Full access deletes and shares, and what it never does', () => {
    expect(scopeLabel('write')).toBe('Full access');
    for (const runsServer of [true, false]) {
      const words = scopeDetail('write', runsServer);
      for (const w of [
        'delete books',
        'share books',
        'can’t invite or remove people, connect other agents or change how you sign in',
      ])
        expect(words).toContain(w);
      // Only people do these, in the app.
      expect(words).not.toMatch(/settings|source folders/);
    }
  });

  it('tells only whoever runs the server about its folders and backups', () => {
    expect(scopeDetail('write', true)).toMatch(/new files in its folders and make backups/);
    expect(scopeDetail('write', false)).not.toMatch(/server|folders|backups/);
  });

  it('says that Read only changes nothing', () => {
    expect(scopeLabel('read')).toBe('Read only');
    expect(scopeDetail('read', true)).toContain('can’t change anything');
  });
});
