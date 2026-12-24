import { useId, type ReactNode } from 'react';
import type { Shelf } from '@carrel/shared';
import { byLibrary, useLibraries } from '../lib/libraries';

/** Shelves to pick from, under the names of their libraries. */
export function ShelfChoices({
  shelves,
  headingClass,
  children,
}: {
  shelves: Shelf[];
  headingClass: string;
  children: (shelf: Shelf) => ReactNode;
}) {
  const id = useId();
  const { two } = useLibraries();
  return byLibrary(shelves, two).map(({ title, shelves }, n) => (
    <div
      key={title ?? 'shelves'}
      className="flex flex-col"
      role={title ? 'group' : undefined}
      aria-labelledby={title ? `${id}-${n}` : undefined}
    >
      {title && (
        <h3 id={`${id}-${n}`} className={`group-label ${headingClass}`}>
          {title}
        </h3>
      )}
      {shelves.map(children)}
    </div>
  ));
}
