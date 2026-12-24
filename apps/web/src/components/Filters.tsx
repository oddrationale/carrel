/**
 * Narrowing the books one is looking at: the Filter button and its choices, and the filters that are on, each with a
 * way to take it off. Nothing of them shows until there is one.
 */
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ListFilter, X } from 'lucide-react';
import { libraryRoute } from '../router';
import { libraryHomeOptions } from '../lib/library-queries';
import { useLibraries } from '../lib/libraries';
import { meQuery } from '../lib/places';
import {
  chips,
  FORMAT_NAMES,
  FORMAT_ORDER,
  isFiltered,
  unfiltered,
  wishFor,
  withWish,
  type Wish,
} from '../lib/filters';
import type { LibrarySearch } from '../lib/library-search';
import { Dialog } from './Dialog';
import { Segmented } from './ui';

/** Changes what the address says, in the same view. */
export function useSetSearch() {
  const navigate = useNavigate({ from: '/' });
  return (to: (s: LibrarySearch) => LibrarySearch) =>
    void navigate({ search: to, replace: true, resetScroll: false });
}

export function FilterButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="btn btn-sm"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <ListFilter size={18} strokeWidth={1.75} aria-hidden /> Filter
      </button>
      {open && <FilterDialog onClose={() => setOpen(false)} />}
    </>
  );
}

const WISHES: { value: Wish; label: string }[] = [
  { value: 'any', label: 'Any' },
  { value: 'has', label: 'Has' },
  { value: 'lacks', label: 'Hasn’t' },
];

function FilterDialog({ onClose }: { onClose: () => void }) {
  const search = libraryRoute.useSearch();
  const set = useSetSearch();
  const home = useQuery(libraryHomeOptions).data;
  const me = useQuery(meQuery).data?.user.id;
  const { two } = useLibraries();
  // What some book here has, and what is filtered by already.
  const formats = FORMAT_ORDER.filter(
    (f) => home?.formats?.includes(f) || wishFor(search, f) !== 'any',
  );
  const people = home?.sharing?.filter((p) => p.id !== me) ?? [];
  return (
    <Dialog
      open
      onClose={onClose}
      title="Filter books"
      footer={
        <>
          <button
            type="button"
            className="btn btn-text"
            disabled={!isFiltered(search)}
            onClick={() => set(unfiltered)}
          >
            Clear all
          </button>
          <span className="flex-1" />
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {formats.map((f) => (
          <div key={f} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body" aria-hidden>
              {FORMAT_NAMES[f]}
            </span>
            <Segmented
              label={FORMAT_NAMES[f]}
              value={wishFor(search, f)}
              onChange={(wish) => set((s) => withWish(s, f, wish))}
              options={WISHES}
            />
          </div>
        ))}
        {/* (In the shared library everyone sees everything, and its people are above the books.) */}
        {two && search.whose !== 'shared' && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body" aria-hidden>
              Who sees it
            </span>
            <Segmented
              label="Who sees it"
              value={search.audience ?? 'any'}
              onChange={(v) => set((s) => ({ ...s, audience: v === 'any' ? undefined : v }))}
              options={[
                { value: 'any' as const, label: 'Anyone' },
                { value: 'private' as const, label: 'Only you' },
                { value: 'everyone' as const, label: 'Everyone' },
              ]}
            />
          </div>
        )}
        {two && !search.whose && people.length > 0 && (
          <label className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body">Added by</span>
            <span className="relative">
              <select
                className="h-10 appearance-none rounded-full border border-outline bg-transparent pr-10 pl-4 text-[14px] dark:bg-surface"
                value={search.by ?? ''}
                onChange={(e) => set((s) => ({ ...s, by: e.target.value || undefined }))}
              >
                <option value="">Anyone</option>
                {me && <option value={me}>You</option>}
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={18}
                className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-text-muted"
              />
            </span>
          </label>
        )}
      </div>
    </Dialog>
  );
}

/** The filters that are on. `children` follow them. */
export function FilterChips({ children }: { children?: React.ReactNode }) {
  const search = libraryRoute.useSearch();
  const set = useSetSearch();
  const people = useQuery(libraryHomeOptions).data?.sharing;
  const me = useQuery(meQuery).data?.user.id;
  const on = chips(search, me, people);
  if (!on.length && !children) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
      {on.map((chip) => (
        <button
          key={chip.label}
          type="button"
          className="chip"
          aria-label={`Remove filter: ${chip.label}`}
          onClick={() => set(() => chip.without)}
        >
          {chip.label} <X size={16} aria-hidden />
        </button>
      ))}
      {on.length > 1 && (
        <button type="button" className="btn btn-sm btn-text" onClick={() => set(unfiltered)}>
          Clear all
        </button>
      )}
      {children}
    </div>
  );
}
