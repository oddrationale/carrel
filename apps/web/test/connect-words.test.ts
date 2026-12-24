import { describe, expect, it } from 'vite-plus/test';
import { scopeDetail, scopeLabel } from '@carrel/shared';

describe('what people approve', () => {
  it('says that Full access deletes, shares and changes settings, and what it never does', () => {
    expect(scopeLabel('write')).toBe('Full access');
    for (const runsServer of [true, false]) {
      const words = scopeDetail('write', runsServer);
      for (const w of [
        'delete books',
        'share books',
        'change settings',
        'can’t connect other agents',
      ])
        expect(words).toContain(w);
    }
  });

  it('tells only whoever runs the server about people and source folders', () => {
    expect(scopeDetail('write', true)).toMatch(/remove people.*source folders/);
    expect(scopeDetail('write', false)).not.toMatch(/people|server|folders/);
  });

  it('says that Read only changes nothing', () => {
    expect(scopeLabel('read')).toBe('Read only');
    expect(scopeDetail('read', true)).toContain('can’t change anything');
  });
});
