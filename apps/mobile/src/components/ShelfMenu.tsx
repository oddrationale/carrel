import { deleteShelfText, shelfSharedLine, type Shelf } from '@carrel/client';
import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, View } from 'react-native';

import { useAway } from '@/api/library';
import { useInvalidateLibrary } from '@/api/queries';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { IconButton } from './Button';
import { Icon } from './Icon';
import { NEEDS_CONNECTION } from './LibraryNote';
import { Sheet } from './Sheet';
import { SheetAction } from './SheetAction';
import { ShelfNameSheet } from './ShelfSheets';
import { Text } from './Text';

/** Chooses books from the library for a shelf. */
export const addBooksTo = (shelf: Pick<Shelf, 'id' | 'name' | 'shared'>) =>
  router.push({
    pathname: '/pick',
    params: {
      for: 'shelf',
      id: shelf.id,
      name: shelf.name,
      ...(shelf.shared ? { whose: 'shared' } : {}),
    },
  });

/** Who sees a shelf, under its name. */
export function ShelfSeenBy({ shelf }: { shelf: Shelf }) {
  const { colors } = useTheme();
  return (
    <View className="flex-row items-center gap-1.5 px-4 pb-2">
      <Icon name={shelf.shared ? 'people' : 'lock'} size={16} color={colors['text-muted']} />
      <Text variant="caption" muted className="shrink">
        {shelfSharedLine(shelf) ?? 'Only you see it'}
      </Text>
    </View>
  );
}

/** What can be done with a shelf. */
export function ShelfMenu({ shelf, onDeleted }: { shelf: Shelf; onDeleted: () => void }) {
  const { client } = useSession();
  const away = useAway();
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const [open, setOpen] = useState<null | 'menu' | 'rename'>(null);
  const changeable = shelf.canChange !== false;
  const { id, name } = shelf;
  const remove = () => {
    setOpen(null);
    Alert.alert(`Delete the shelf “${name}”?`, deleteShelfText(shelf), [
      { text: 'Keep it', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await client.deleteShelf(id);
            onDeleted();
            snack.show(`Deleted the shelf “${name}”.`);
            await invalidate();
          } catch (e) {
            snack.show(e instanceof Error ? e.message : 'Couldn’t delete the shelf.');
          }
        },
      },
    ]);
  };
  return (
    <>
      <IconButton icon="more" label="More for this shelf" onPress={() => setOpen('menu')} />
      <Sheet
        visible={open === 'menu'}
        onClose={() => setOpen(null)}
        title={name}
        note={away ? NEEDS_CONNECTION : shelfSharedLine(shelf)}
      >
        <SheetAction
          icon="plus"
          label="Add books"
          disabled={away}
          onPress={() => {
            setOpen(null);
            addBooksTo(shelf);
          }}
        />
        {changeable ? (
          <>
            <SheetAction
              icon="pencil"
              label="Rename"
              disabled={away}
              onPress={() => setOpen('rename')}
            />
            <View className="mx-6 border-t border-border" />
            <SheetAction
              icon="trash"
              label="Delete shelf"
              danger
              disabled={away}
              onPress={remove}
            />
          </>
        ) : null}
      </Sheet>
      <ShelfNameSheet
        shelf={{ id, name }}
        visible={open === 'rename' && changeable}
        onClose={() => setOpen(null)}
        onSaved={() => {}}
      />
    </>
  );
}
