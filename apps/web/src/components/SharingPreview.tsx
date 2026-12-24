import { NOTHING_TO_SHARE, seenFileLine, seenItemLine, staysHidden } from '@carrel/shared';
import type { SharingBook } from '../lib/share-preview';

/** What others would see of one book: its files, and what of it they won't. */
export function SeenOfBook({ book }: { book: SharingBook }) {
  return (
    <>
      {!!book.files?.length && (
        <ul className="text-caption text-text-muted" aria-label={`Files of ${book.title}`}>
          {book.files.map((f) => (
            <li key={f.id} className="break-words">
              {seenFileLine(f, book.title)}
            </li>
          ))}
        </ul>
      )}
      {!!book.items?.length && (
        <ul className="text-caption text-text-muted" aria-label={`Also shared with ${book.title}`}>
          {book.items.map((i) => (
            <li key={i.id} className="break-words">
              {seenItemLine(i)}
            </li>
          ))}
        </ul>
      )}
      {!!book.hidden.length && (
        <p className="text-caption break-words text-text-muted">{staysHidden(book.hidden, book)}</p>
      )}
    </>
  );
}

/** The list before sharing: everything others will see, and which books can't be shared, with why. */
export function EveryoneWillSee({ books }: { books: SharingBook[] }) {
  const seen = books.filter((b) => !b.cannot && !b.already);
  const stuck = books.filter((b) => b.cannot && !b.already);
  return (
    <>
      {seen.length > 0 && (
        <section aria-labelledby="everyone-will-see">
          <h3 id="everyone-will-see" className="text-body font-medium">
            What everyone will see
          </h3>
          <ul className="mt-1 flex flex-col gap-2">
            {seen.map((b) => (
              <li
                key={b.id}
                // Hundreds of books: only those in view are drawn.
                style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 48px' }}
              >
                {/* (One book alone is named above already.) */}
                {books.length > 1 && <p className="text-body break-words">{b.title}</p>}
                <SeenOfBook book={b} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {stuck.length > 0 && (
        <section aria-labelledby="cannot-be-shared">
          <h3 id="cannot-be-shared" className="text-body font-medium">
            Can’t be shared
          </h3>
          <ul className="mt-1 flex flex-col gap-2">
            {stuck.map((b) => (
              <li key={b.id}>
                <p className="text-body break-words">{b.title}</p>
                <p className="text-caption text-text-muted">{NOTHING_TO_SHARE[b.cannot!]}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
