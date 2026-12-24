import { describe, expect, it } from 'vite-plus/test';
import { placeAfter, readerPlaceState } from '../../mobile/src/lib/reader-place';

describe('opening an ebook on Android', () => {
  const settled = { isFetchedAfterMount: true, fetchStatus: 'idle' } as const;
  const success = { ...settled, status: 'success' } as const;
  const failure = { ...settled, status: 'error' } as const;

  it('waits for a fresh lookup and opens when it succeeds, even with no saved place', () => {
    expect(readerPlaceState(false, false, { ...success, isFetchedAfterMount: false })).toBe(
      'waiting',
    );
    expect(readerPlaceState(false, false, success)).toBe('ready');
  });

  it('blocks opening after an error and waits again on retry', () => {
    expect(readerPlaceState(false, false, failure)).toBe('failed');
    expect(readerPlaceState(false, false, { ...failure, fetchStatus: 'fetching' })).toBe('waiting');
    expect(readerPlaceState(false, false, success)).toBe('ready');
  });

  it('allows links and keeps a book open even if progress could not be read', () => {
    expect(readerPlaceState(false, true, failure)).toBe('ready');
    expect(readerPlaceState(true, false, failure)).toBe('ready');
  });
});

describe('opening the page again on Android', () => {
  it('goes back to the newest place, also when the page ended while it scrolled', () => {
    const at = (page: number) => ({ href: `#page=${page}` });
    const place = [
      { type: 'relocate', locator: at(3) },
      { type: 'move', locator: at(4) },
      { type: 'move', locator: at(5) },
      { type: 'zoom' },
    ].reduce(placeAfter<ReturnType<typeof at>>, null);
    expect(place).toEqual(at(5));
  });
});
