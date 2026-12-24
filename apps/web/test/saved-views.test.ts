import { describe, expect, it } from 'vite-plus/test';
import { goneFromView, knownViews, viewChanged, viewSearch } from '@carrel/shared';

const view = {
  id: 'v1',
  name: 'To share',
  filters: { whose: 'mine' as const, has: 'audiobook', audience: 'private' as const },
  sort: 'added' as const,
};

describe('a saved view', () => {
  it('can be saved again once it is looked at otherwise, also in another order', () => {
    const search = viewSearch(view);
    expect(viewChanged(search, view, 'added')).toBe(false);
    expect(viewChanged(search, view, 'title')).toBe(true);
    expect(viewChanged({ ...search, has: 'audiobook,pdf' }, view, 'added')).toBe(true);
    expect(viewChanged({ ...search, audience: undefined }, view, 'added')).toBe(true);
    // One without an order takes any.
    const { sort: _sort, ...any } = view;
    expect(viewChanged(search, any, 'title')).toBe(false);
  });

  it('says what it looks for that isn’t there any more', () => {
    const me = 'me';
    expect(goneFromView({ shelf: 's' }, { me, shelves: [] })).toContain('shelf');
    expect(goneFromView({ shelf: 's' }, { me, shelves: [{ id: 's' }] })).toBeUndefined();
    expect(goneFromView({ author: 'a' }, { me, authors: [] })).toContain('author');
    expect(goneFromView({ series: 'Tides' }, { me, series: [] })).toContain('series');
    expect(goneFromView({ series: 'Tides' }, { me, series: [{ name: ' tides' }] })).toBeUndefined();
    expect(goneFromView({ addedBy: 'sam' }, { me, people: [] })).toContain('person');
    // One’s own books are there, shared or not.
    expect(goneFromView({ addedBy: me }, { me, people: [] })).toBeUndefined();
  });

  it('says nothing of what isn’t known yet', () => {
    const all = { shelf: 's', author: 'a', series: 'Tides', addedBy: 'sam' };
    expect(goneFromView(all, { me: 'me' })).toBeUndefined();
  });

  it('is read back only when it is whole', () => {
    expect(knownViews([view, { name: 'x' }])).toEqual([view]);
    for (const kept of [undefined, null, 'x', {}]) expect(knownViews(kept)).toEqual([]);
  });
});
