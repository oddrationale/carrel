import {
  ApiError,
  isFiltered,
  VIEW_NAME_MAX,
  viewChanged,
  viewFilters,
  type BookSort,
  type LibrarySearch,
  type SavedView,
} from '@carrel/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';

import { useAway, useLibraryLists } from '@/api/library';
import { useQueryKey } from '@/api/queries';
import { useViewKeeper } from '@/offline/hooks';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button, IconButton } from './Button';
import { NEEDS_CONNECTION } from './LibraryNote';
import { Sheet } from './Sheet';
import { SheetAction } from './SheetAction';
import { TextField } from './TextField';

const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong. Try again.';

/** Hears of the person's saved views. The phone keeps them, so they open without a connection too. */
export function useKeepViews() {
  const { client } = useSession();
  const keeper = useViewKeeper();
  const key = useQueryKey();
  const { lists } = useLibraryLists();
  const { data } = useQuery({
    queryKey: [key, 'views'],
    queryFn: () => client.views(),
    enabled: !!lists,
  });
  useEffect(() => {
    if (data) keeper.hearViews(data.items);
  }, [data, keeper]);
}

/** After one was changed here: `change` says what of it. An answer that was on its way is older than that. */
function useChangedViews() {
  const keeper = useViewKeeper();
  const qc = useQueryClient();
  const key = useQueryKey();
  return async (change: () => void) => {
    const queryKey = [key, 'views'];
    await qc.cancelQueries({ queryKey });
    change();
    qc.setQueryData(queryKey, { items: keeper.now.views });
    void qc.invalidateQueries({ queryKey });
  };
}

/** Saves what is filtered, unless it is a saved view as it stands. */
export function SaveViewButton({
  search,
  view,
  sort,
}: {
  search: LibrarySearch;
  /** The one they are in. */
  view: SavedView | undefined;
  sort: BookSort;
}) {
  const { client } = useSession();
  const keeper = useViewKeeper();
  const away = useAway();
  const snack = useSnackbar();
  const changed = useChangedViews();
  const [open, setOpen] = useState(false);
  if (view ? !viewChanged(search, view, sort) : !isFiltered(search)) return null;
  const save = async (name: string, replace: boolean) => {
    const same = name.toLocaleLowerCase() === view?.name.toLocaleLowerCase();
    const saved = await client.saveView({
      name,
      filters: viewFilters(search),
      sort,
      // (Saving over the view one is in needs no second question.)
      ...(replace || same ? { replace: true } : {}),
    });
    await changed(() => keeper.isSaved(saved));
    snack.show(`Saved “${saved.name}”.`);
  };
  return (
    <>
      <Button
        size="sm"
        variant="text"
        icon="bookmark"
        label="Save view"
        disabled={away}
        onPress={() => setOpen(true)}
      />
      {open ? (
        <ViewNameSheet
          title="Save view"
          action="Save"
          initial={view?.name ?? ''}
          onSubmit={save}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function ViewNameSheet({
  title,
  action,
  initial,
  onSubmit,
  onClose,
}: {
  title: string;
  action: 'Save' | 'Rename';
  initial: string;
  /** `replace`: they were told the name is taken, and said to take it over. */
  onSubmit: (name: string, replace: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  /** The name they may take over. */
  const [taken, setTaken] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (replace: boolean) => {
    if (busy) return;
    if (!name.trim()) return setError('Give the view a name.');
    setBusy(true);
    try {
      await onSubmit(name.trim(), replace);
      onClose();
    } catch (e) {
      setError(message(e));
      setTaken(e instanceof ApiError && e.code === 'name_taken' && action === 'Save');
      setBusy(false);
    }
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title={title}
      closeButton={false}
      footer={
        <View className="flex-1 flex-row justify-end gap-3">
          <Button label="Cancel" onPress={onClose} />
          <Button
            label={taken ? 'Replace it' : action}
            variant="primary"
            loading={busy}
            onPress={() => void submit(taken)}
          />
        </View>
      }
    >
      <View className="px-6">
        <TextField
          label="Name"
          value={name}
          onChangeText={(t) => {
            setName(t);
            setError(null);
            setTaken(false);
          }}
          maxLength={VIEW_NAME_MAX}
          placeholder="Audiobooks to share"
          hint="Only you see your views."
          autoFocus
          returnKeyType="done"
          // (Taking a name over is only for the button that says so.)
          onSubmitEditing={() => void submit(false)}
          error={error}
        />
      </View>
    </Sheet>
  );
}

/** Asks first, and then deletes a view. */
export function useDeleteView(onDeleted: (view: SavedView) => void) {
  const { client } = useSession();
  const keeper = useViewKeeper();
  const snack = useSnackbar();
  const changed = useChangedViews();
  const remove = async (view: SavedView) => {
    try {
      await client.deleteView(view.id);
    } catch (e) {
      // (Deleted on another device meanwhile: that is what was asked for.)
      if (!(e instanceof ApiError && e.status === 404)) return snack.show(message(e));
    }
    onDeleted(view);
    await changed(() => keeper.hearViews(keeper.now.views.filter((v) => v.id !== view.id)));
    snack.show(`Deleted the view “${view.name}”.`);
  };
  return (view: SavedView) =>
    Alert.alert('Delete this view?', 'Only the view goes. The books stay as they are.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void remove(view) },
    ]);
}

/** What can be done with a view. */
export function ViewMenu({ view, onDelete }: { view: SavedView; onDelete: () => void }) {
  const { client } = useSession();
  const keeper = useViewKeeper();
  const away = useAway();
  const snack = useSnackbar();
  const changed = useChangedViews();
  const [open, setOpen] = useState<null | 'menu' | 'rename'>(null);
  return (
    <>
      <IconButton icon="more" label="More for this view" onPress={() => setOpen('menu')} />
      <Sheet
        visible={open === 'menu'}
        onClose={() => setOpen(null)}
        title={view.name}
        note={away ? NEEDS_CONNECTION : 'Only you see your views.'}
      >
        <SheetAction
          icon="pencil"
          label="Rename"
          disabled={away}
          onPress={() => setOpen('rename')}
        />
        <View className="mx-6 border-t border-border" />
        <SheetAction
          icon="trash"
          label="Delete view"
          danger
          disabled={away}
          onPress={() => {
            setOpen(null);
            onDelete();
          }}
        />
      </Sheet>
      {open === 'rename' ? (
        <ViewNameSheet
          title="Rename view"
          action="Rename"
          initial={view.name}
          onClose={() => setOpen(null)}
          onSubmit={async (name) => {
            const renamed = await client.renameView(view.id, name);
            await changed(() =>
              keeper.hearViews(keeper.now.views.map((v) => (v.id === view.id ? renamed : v))),
            );
            snack.show(`Renamed to “${renamed.name}”.`);
          }}
        />
      ) : null}
    </>
  );
}
