import { expect, it } from 'vite-plus/test';
import { FULL_ACCESS, scopeLabel } from '@carrel/shared';

it('says that Full access deletes and shares', () => {
  expect(scopeLabel('read')).toBe('Read only');
  expect(scopeLabel('write')).toBe('Full access');
  expect(FULL_ACCESS).toContain('delete and share');
});
