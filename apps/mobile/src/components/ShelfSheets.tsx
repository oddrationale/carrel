import { SHELF_LIBRARIES, shelvesFor, type BookDetail } from '@carrel/client';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';

import { useInvalidateLibrary, useLibraryHome, useShelves } from '@/api/queries';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';

import { Button } from './Button';
import { CheckBox } from './CheckBox';
import { Chip } from './Chip';
import { Icon } from './Icon';
import { Sheet } from './Sheet';
import { Text } from './Text';
import { TextField } from './TextField';

const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong. Try again.';

function ShelfNameForm({
  shelf,
  library = 'mine',
  onlyMine,
  visible,
  onClose,
  onSaved,
}: {
  shelf?: { id: string; name: string };
  /** What is chosen at first, when others are here */
  library?: keyof typeof SHELF_LIBRARIES;
  /** For a book that can't go on a shared shelf */
  onlyMine?: boolean;
  visible: boolean;
  onClose: () => void;
  onSaved: (shelf: { id: string; name: string }) => void | Promise<void>;
}) {
  const { client } = useSession();
  const invalidate = useInvalidateLibrary();
  const [name, setName] = useState(shelf?.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [whose, setWhose] = useState(library);
  const others = useLibraryHome().data?.hasOtherPeople;
  // (A server from before shared shelves doesn't list any, not even none.)
  const knowsShared = !!useShelves().data?.shared;
  const choose = !shelf && !onlyMine && !!others && knowsShared;
  const save = async () => {
    const n = name.trim();
    if (!n) return setError('Give the shelf a name.');
    setBusy(true);
    try {
      const s = shelf
        ? await client.renameShelf(shelf.id, n)
        : await client.createShelf(n, choose && whose === 'shared');
      await onSaved({ id: s.id, name: s.name });
      onClose();
      await invalidate();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={shelf ? 'Rename shelf' : 'New shelf'}
      closeButton={false}
      footer={
        <View className="flex-1 flex-row justify-end gap-3">
          <Button label="Cancel" onPress={onClose} />
          <Button
            label={shelf ? 'Save' : 'Make shelf'}
            variant="primary"
            loading={busy}
            onPress={save}
          />
        </View>
      }
    >
      <View className="gap-4 px-6">
        <TextField
          label="Name"
          value={name}
          onChangeText={(t) => {
            setName(t);
            setError(null);
          }}
          placeholder="Books about the sea"
          autoFocus
          returnKeyType="done"
          onSubmitEditing={() => void save()}
          error={error}
        />
        {choose ? (
          <View className="gap-2">
            <Text variant="caption" muted>
              Library
            </Text>
            <View className="flex-row gap-2">
              {(['mine', 'shared'] as const).map((w) => (
                <Chip
                  key={w}
                  label={SHELF_LIBRARIES[w].label}
                  selected={whose === w}
                  onPress={() => setWhose(w)}
                />
              ))}
            </View>
            <Text variant="caption" muted>
              {SHELF_LIBRARIES[whose].hint}
            </Text>
          </View>
        ) : null}
      </View>
    </Sheet>
  );
}

/** Name a new shelf and, when others are here, say which library it's for. Or rename one. */
export function ShelfNameSheet(props: Parameters<typeof ShelfNameForm>[0]) {
  // Every opening starts from the shelf's name.
  const [opened, setOpened] = useState({ n: 0, was: props.visible });
  if (opened.was !== props.visible)
    setOpened({ n: opened.n + (props.visible ? 1 : 0), was: props.visible });
  return <ShelfNameForm key={opened.n} {...props} />;
}

/** The shelves a book is on: tick to add, untick to take off. */
export function BookShelvesSheet({
  book,
  visible,
  onClose,
}: {
  book: BookDetail;
  visible: boolean;
  onClose: () => void;
}) {
  const { client } = useSession();
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const shelves = useShelves();
  const invalidate = useInvalidateLibrary();
  const [naming, setNaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What was just ticked or unticked, until the book says the same. */
  const [changed, setChanged] = useState<Record<string, boolean>>({});
  const on = (id: string) =>
    changed[id] ?? [...book.shelves, ...(book.sharedShelves ?? [])].some((s) => s.id === id);

  const toggle = async (id: string, add: boolean) => {
    setError(null);
    setChanged((c) => ({ ...c, [id]: add }));
    try {
      await (add ? client.addToShelf(id, book.id) : client.removeFromShelf(id, book.id));
      await invalidate();
    } catch (e) {
      setError(message(e));
    } finally {
      setChanged(({ [id]: _done, ...rest }) => rest);
    }
  };

  const items = shelvesFor(shelves.data, [book]);
  return (
    <>
      <Sheet visible={visible && !naming} onClose={onClose} title="Add to shelf" note={book.title}>
        <ScrollView style={{ maxHeight: height * 0.5 }}>
          {shelves.isLoading ? <ActivityIndicator className="py-4" /> : null}
          {items.map((s) => (
            <Pressable
              key={s.id}
              accessibilityRole="checkbox"
              accessibilityLabel={s.shared ? `${s.name}, shared` : s.name}
              accessibilityState={{ checked: on(s.id) }}
              onPress={() => void toggle(s.id, !on(s.id))}
              android_ripple={{ color: colors['surface-2'] }}
              className="min-h-14 flex-row items-center gap-4 px-6 py-2"
            >
              <CheckBox on={on(s.id)} />
              <Text variant="body-strong" className="flex-1">
                {s.name}
              </Text>
              {s.shared ? <Icon name="people" size={20} color={colors['text-muted']} /> : null}
            </Pressable>
          ))}
          {shelves.data && !items.length ? (
            <Text muted className="px-6 pb-2">
              No shelves yet.
            </Text>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => setNaming(true)}
            android_ripple={{ color: colors['surface-2'] }}
            className="min-h-14 flex-row items-center gap-4 px-6 py-2"
          >
            <Icon name="plus" size={24} color={colors.primary} />
            <Text variant="body-strong" tone="primary">
              New shelf
            </Text>
          </Pressable>
        </ScrollView>
        {error ? (
          <Text tone="danger" className="px-6 pt-2">
            {error}
          </Text>
        ) : null}
      </Sheet>
      <ShelfNameSheet
        visible={visible && naming}
        onlyMine={!book.shared}
        onClose={() => setNaming(false)}
        onSaved={async (s) => {
          await client.addToShelf(s.id, book.id);
        }}
      />
    </>
  );
}
