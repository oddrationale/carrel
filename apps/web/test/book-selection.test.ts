import { keepPreviousData, QueryClient, QueryObserver } from '@tanstack/react-query';
import { booksOnShelf } from '@carrel/shared';
import { expect, it } from 'vite-plus/test';

it('waits for the newly chosen shelf before deciding which books are on it', async () => {
  const client = new QueryClient();
  const onA = { id: 'on-a' };
  const onNeither = { id: 'on-neither' };
  const selected = [onA, onNeither];
  const observer = new QueryObserver(client, {
    queryKey: ['shelf', 'A'],
    queryFn: async () => [onA],
    placeholderData: keepPreviousData,
  });
  const unsubscribe = observer.subscribe(() => {});
  try {
    let resolveB!: (books: { id: string }[]) => void;
    const onB = new Promise<{ id: string }[]>((resolve) => {
      resolveB = resolve;
    });
    expect(booksOnShelf(selected, await observer.refetch())).toEqual([onA]);
    observer.setOptions({
      queryKey: ['shelf', 'B'],
      queryFn: () => onB,
      placeholderData: keepPreviousData,
    });
    const waiting = observer.getCurrentResult();
    expect(waiting).toMatchObject({ data: [onA], isPlaceholderData: true });
    expect(booksOnShelf(selected, waiting)).toBeUndefined();
    resolveB([]);
    expect(booksOnShelf(selected, await observer.refetch())).toEqual([]);
  } finally {
    unsubscribe();
    client.clear();
  }
});
