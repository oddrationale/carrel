import type { Edition } from '@carrel/shared';

export type Added =
  | { state: 'added'; shared: boolean; couldNotShare?: boolean }
  /** Nothing was added, or it was taken out again. */
  | { state: 'cancelled' }
  /** Cancelled too late, and it couldn't be taken out again. */
  | { state: 'left' };

/**
 * Send files, add them to a book and share them if asked. Cancelled at any moment, nothing is shared and nothing
 * stays: what the server was adding just then is taken out again.
 */
export async function addFile<F>(
  files: F[],
  {
    share,
    send,
    addEdition,
    shareEdition,
    removeEdition,
    cancelled,
  }: {
    share: boolean;
    send: (file: F) => Promise<string>;
    addEdition: (uploads: { upload: string }[]) => Promise<Pick<Edition, 'id'>>;
    shareEdition: (id: string) => Promise<unknown>;
    removeEdition: (id: string) => Promise<unknown>;
    cancelled: () => boolean;
  },
): Promise<Added> {
  let id: string;
  try {
    const uploads: { upload: string }[] = [];
    for (const f of files) {
      if (cancelled()) return { state: 'cancelled' };
      uploads.push({ upload: await send(f) });
    }
    if (cancelled()) return { state: 'cancelled' };
    ({ id } = await addEdition(uploads));
  } catch (e) {
    if (cancelled()) return { state: 'cancelled' };
    throw e;
  }
  const undo = (): Promise<Added> =>
    removeEdition(id).then(
      () => ({ state: 'cancelled' }),
      () => ({ state: 'left' }),
    );
  if (cancelled()) return undo();
  if (!share) return { state: 'added', shared: false };
  const shared = await shareEdition(id).then(
    () => true,
    () => false,
  );
  if (cancelled()) return undo();
  return { state: 'added', shared, ...(shared ? {} : { couldNotShare: true }) };
}
