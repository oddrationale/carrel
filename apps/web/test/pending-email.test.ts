import { beforeEach, expect, test, vi } from 'vite-plus/test';
import { loadPending, savePending } from '../src/lib/pending-email';

const asked = { email: 'ishmael@example.com', request: 'secret', at: 1_000_000 };
const MINUTE = 60_000;

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  return () => vi.unstubAllGlobals();
});

test('a code that was asked for is still waited for after a reload, while it works', () => {
  savePending('sign-in', asked);
  expect(loadPending('sign-in', asked.at + 14 * MINUTE)).toEqual(asked);
  expect(loadPending('address', asked.at)).toBeNull();
  expect(loadPending('sign-in', asked.at + 15 * MINUTE)).toBeNull();
  // Gone for good, not only hidden.
  expect(loadPending('sign-in', asked.at)).toBeNull();
});

test('nothing is waited for once it was used, or when what was kept makes no sense', () => {
  savePending('sign-in', asked);
  savePending('sign-in', null);
  expect(loadPending('sign-in', asked.at)).toBeNull();
  for (const odd of ['{', '7', '{"email":"a@example.com","at":1}']) {
    localStorage.setItem('carrel.email.sign-in', odd);
    expect(loadPending('sign-in', 1)).toBeNull();
  }
});

test('without storage it lasts as long as the page', () => {
  vi.stubGlobal('localStorage', {
    getItem() {
      throw new Error('off');
    },
    setItem() {
      throw new Error('off');
    },
  });
  expect(() => savePending('sign-in', asked)).not.toThrow();
  expect(loadPending('sign-in', asked.at)).toBeNull();
});
