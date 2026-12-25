/**
 * What this needs of a TanStack `QueryClient`. (This package doesn't depend on it: both apps bring their own.)
 */
interface Query {
  queryKey: readonly unknown[];
  state: { data: unknown; fetchStatus: string; isInvalidated: boolean };
}
interface Queries {
  getQueryCache(): {
    subscribe(
      listener: (event: {
        type: string;
        query: Query;
        action?: { type: string; manual?: boolean };
      }) => void,
    ): () => void;
  };
  invalidateQueries(filters: { queryKey: readonly unknown[]; exact: true }): Promise<void>;
}

/**
 * A first answer that was overtaken is asked for once more. While something is loaded for the first time,
 * `invalidateQueries` doesn't ask again, but waits for the answer that is on its way. That one can be from before the
 * change, and then nothing would ask any more. (What has an answer already is asked again at once, so this is only
 * ever once for each thing that is loaded. When no answer comes, whoever asks next gets one from after the change.)
 */
export function askOvertakenAgain(queries: Queries): () => void {
  const overtaken = new WeakSet<Query>();
  return queries.getQueryCache().subscribe(({ query, action }) => {
    const { data, fetchStatus, isInvalidated } = query.state;
    const first = data === undefined && fetchStatus !== 'idle';
    // (After one that failed it is marked already, and says nothing of another change.)
    if (action?.type === 'fetch' && first && isInvalidated) overtaken.add(query);
    if (action?.type === 'invalidate' && first) overtaken.add(query);
    if (action?.type === 'success' && !action.manual && overtaken.delete(query))
      void queries.invalidateQueries({ queryKey: query.queryKey, exact: true });
  });
}
