import type { Bookmark } from '@carrel/client';
import { uuid } from 'expo';
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { FlatList, Pressable, useWindowDimensions, View } from 'react-native';

import { newBookmark, whereIs, type PlaceOnPage } from '@/lib/bookmark';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button, IconButton } from './Button';
import { Segmented } from './Segmented';
import { Sheet } from './Sheet';
import { Text } from './Text';
import { TextField } from './TextField';

/** This person's bookmarks in one file of a book, in its order. */
export function useBookmarks(editionId: string): Bookmark[] {
  const { phone } = useSession();
  const all = useSyncExternalStore(phone.bookmarks.subscribe, () => phone.bookmarks.all);
  return useMemo(() => all.filter((b) => b.editionId === editionId), [all, editionId]);
}

/** Runs a change of a bookmark. Returns whether the phone could keep it, and says so if not. */
function useKeepBookmark() {
  const snack = useSnackbar();
  return (change: () => void): boolean => {
    try {
      change();
      return true;
    } catch {
      snack.show('Can’t save the bookmark: this phone is full. Free up some space.');
      return false;
    }
  };
}

/** Adds one, and offers to name it. */
export function useAddBookmark(editionId: string, onName: (id: string) => void) {
  const { phone } = useSession();
  const snack = useSnackbar();
  const keep = useKeepBookmark();
  return (place: PlaceOnPage) => {
    const id = uuid.v4();
    const bookmark = newBookmark(editionId, place, id, phone.clock.now().at);
    if (keep(() => phone.bookmarks.save(bookmark)))
      snack.show('Bookmark added.', { action: 'Add name', onAction: () => onName(id) });
  };
}

interface ListProps {
  bookmarks: Bookmark[];
  /** The parts that say where one is. Without a name the first is its title. */
  where?: (bookmark: Bookmark) => string[];
  onPick: (bookmark: Bookmark) => void;
  onEdit: (bookmark: Bookmark) => void;
}

/** What is in the book (`children`) and the bookmarks beside it, for the readers and the player. */
export function ContentsTabs({
  label,
  children,
  ...list
}: ListProps & { label: string; children: ReactNode }) {
  const [tab, setTab] = useState<'contents' | 'bookmarks'>('contents');
  return (
    <>
      <Segmented
        className="mx-6 mb-3"
        label="Show"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'contents', label },
          { value: 'bookmarks', label: 'Bookmarks', count: list.bookmarks.length },
        ]}
      />
      {tab === 'contents' ? children : <BookmarkList {...list} />}
    </>
  );
}

function BookmarkList({ bookmarks, where: whereOf = whereIs, onPick, onEdit }: ListProps) {
  const { height } = useWindowDimensions();
  return (
    <FlatList
      style={{ maxHeight: height * 0.5 }}
      data={bookmarks}
      keyExtractor={(b) => b.id}
      ListEmptyComponent={
        <Text muted className="px-6 py-2">
          No bookmarks.
        </Text>
      }
      renderItem={({ item: b }) => {
        const where = whereOf(b);
        const title = b.name ?? where.shift()!;
        return (
          <View className="flex-row items-center pr-3">
            <Pressable
              accessibilityRole="button"
              onPress={() => onPick(b)}
              className="min-h-14 min-w-0 flex-1 justify-center py-2 pl-6"
            >
              <Text numberOfLines={2}>{title}</Text>
              {where.length ? (
                <Text variant="caption" muted numberOfLines={1}>
                  {where.join(' · ')}
                </Text>
              ) : null}
            </Pressable>
            <IconButton icon="more" label={`Edit bookmark: ${title}`} onPress={() => onEdit(b)} />
          </View>
        );
      }}
    />
  );
}

/** The name of a bookmark, and deleting it. */
export function BookmarkSheet({
  visible,
  bookmark,
  where = whereIs,
  onClose,
}: {
  visible: boolean;
  bookmark: Bookmark | undefined;
  where?: ListProps['where'];
  onClose: () => void;
}) {
  const { bookmarks } = useSession().phone;
  const keep = useKeepBookmark();
  const [name, setName] = useState('');
  const id = bookmark?.id;
  useEffect(() => {
    if (visible) setName(bookmark?.name ?? '');
    // (A name from another device doesn't change what they are typing.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, id]);
  if (!bookmark) return null;
  const save = () => {
    onClose();
    const next = name.trim() || null;
    if (next !== bookmark.name) keep(() => bookmarks.save({ ...bookmark, name: next }));
  };
  const remove = () => {
    onClose();
    keep(() => bookmarks.remove(bookmark.id));
  };
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Bookmark"
      note={where(bookmark).join(' · ')}
      closeButton={false}
      footer={
        // (With large text they need two lines.)
        <View className="flex-1 flex-row flex-wrap items-center justify-end gap-3">
          <View className="mr-auto">
            <Button variant="danger" icon="trash" label="Delete" onPress={remove} />
          </View>
          <Button label="Cancel" onPress={onClose} />
          <Button label="Save" variant="primary" onPress={save} />
        </View>
      }
    >
      <View className="px-6">
        <TextField
          label="Name"
          value={name}
          onChangeText={setName}
          onSubmitEditing={save}
          maxLength={500}
          autoFocus
          returnKeyType="done"
        />
      </View>
    </Sheet>
  );
}
