import { router } from 'expo-router';

import { useLibraryHome } from '@/api/queries';

import { ListRow, Tag } from './ListRow';

/** Opens Needs attention, and says how many there are. Not there when there are none. */
export function AttentionRow() {
  const count = useLibraryHome().data?.needsLookCount;
  return count ? (
    <ListRow
      title="Needs attention"
      trailing={<Tag kind="warn" label={String(count)} />}
      chevron
      onPress={() => router.push('/attention')}
    />
  ) : null;
}
