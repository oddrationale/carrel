import type { Bookmark } from '@carrel/client';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { FlatList, Pressable, useWindowDimensions, View } from 'react-native';

import { whereIs } from '@/lib/bookmark';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button, IconButton } from './Button';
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
export function useKeepBookmark() {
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

export function BookmarkList({
  bookmarks,
  onPick,
  onEdit,
}: {
  bookmarks: Bookmark[];
  onPick: (bookmark: Bookmark) => void;
  onEdit: (bookmark: Bookmark) => void;
}) {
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
        const where = whereIs(b);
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
  onClose,
}: {
  visible: boolean;
  bookmark: Bookmark | undefined;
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
      note={whereIs(bookmark).join(' · ')}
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
