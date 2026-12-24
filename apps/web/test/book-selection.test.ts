import { keepPreviousData, QueryClient, QueryObserver } from '@tanstack/react-query';
import { booksForShelf } from '@carrel/shared';
import { expect, it } from 'vite-plus/test';

it('waits for the newly chosen shelf before deciding which books can be added', async () => {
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
    expect(booksForShelf(selected, await observer.refetch(), true)).toEqual([onNeither]);
    observer.setOptions({
      queryKey: ['shelf', 'B'],
      queryFn: () => onB,
      placeholderData: keepPreviousData,
    });
    const waiting = observer.getCurrentResult();
    expect(waiting).toMatchObject({ data: [onA], isPlaceholderData: true });
    expect(booksForShelf(selected, waiting, true)).toBeUndefined();
    expect(booksForShelf(selected, waiting, false)).toBeUndefined();
    resolveB([]);
    expect(booksForShelf(selected, await observer.refetch(), true)).toEqual(selected);
  } finally {
    unsubscribe();
    client.clear();
  }
});
