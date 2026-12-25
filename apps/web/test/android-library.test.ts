/** What the Android app's library screens work out themselves: of when the library is, and how a list stays where it is. */
import { describe, expect, it } from 'vite-plus/test';
import { asOf, offsetAfter } from '../../mobile/src/offline/library';

it('says of when the library is', () => {
  const now = new Date(2026, 11, 24, 10, 12).getTime();
  expect(asOf(now, now)).toMatch(/^10:12\sAM$/);
  expect(asOf(new Date(2026, 11, 23, 22, 5).getTime(), now)).toMatch(/^yesterday, 10:05\sPM$/);
  expect(asOf(new Date(2026, 11, 5).getTime(), now)).toBe('December 5');
  // (A phone's clock can be set back.)
  expect(asOf(now + 3_600_000, now)).toMatch(/^11:12\sAM$/);
});

describe('a list that changes above what is on screen', () => {
  const items = (text: string) => text.split('').map((id) => ({ id }));
  const at = (offset: number, columns = 1) => ({ offset, row: 100, columns });

  it('stays where it is', () => {
    // C and what follows is at the top of the screen, a little scrolled past.
    expect(offsetAfter(items('ABCDEF'), items('ABxCDEF'), at(230))).toBe(330);
    expect(offsetAfter(items('ABCDEF'), items('CDEF'), at(230))).toBe(30);
    expect(offsetAfter(items('ABCDEF'), items('ABCDxEF'), at(230))).toBe(230);
    // It is gone itself: then what came after it.
    expect(offsetAfter(items('ABCDEF'), items('xyABDEF'), at(230))).toBe(330);
  });

  it('goes by rows when there are several beside each other', () => {
    expect(offsetAfter(items('ABCDEFGHI'), items('xABCDEFGHI'), at(130, 3))).toBe(130);
    expect(offsetAfter(items('ABCDEFGHI'), items('xyzABCDEFGHI'), at(130, 3))).toBe(230);
  });

  it('shows what is new at its very top, and is left alone when nothing of it is known', () => {
    expect(offsetAfter(items('ABC'), items('xABC'), at(20))).toBe(20);
    expect(offsetAfter(items('ABC'), items('xyz'), at(130))).toBe(130);
    expect(offsetAfter([undefined, undefined], items('AB'), at(130))).toBe(130);
  });
});
