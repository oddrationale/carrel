import { allShelves } from '@carrel/client';
import { useLocalSearchParams, useNavigation, router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useLibraryLists, useShelfLists } from '@/api/library';
import { useAllBooks } from '@/api/queries';
import { Library } from '@/app/(tabs)/library';
import { useBookSelection } from '@/components/BookSelection';
import { TopBar } from '@/components/Screen';
import { ViewBeside } from '@/offline/hooks';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

/** The library to choose books from for a shelf. The one in the Library tab stays where it was left. */
export default function ChooseScreen() {
  const params = useLocalSearchParams<{ shelf: string }>();
  const id = typeof params.shelf === 'string' ? params.shelf.toLowerCase() : '';
  const { phone } = useSession();
  const snack = useSnackbar();
  const shelves = useShelfLists();
  const shelf = allShelves(shelves.data).find((s) => s.id === id);
  const { lists } = useLibraryLists();
  const asked = useAllBooks({ shelf: id }, !lists).data;
  const taken = useMemo(
    () => new Set((lists ? lists.list({ shelf: id }).items : asked)?.map((b) => b.id)),
    [lists, asked, id],
  );
  const { state, dispatch, end, destination, setDestination } = useBookSelection()!;
  // (A shared shelf takes only shared books, so it begins where those are.)
  const [view] = useState(() => phone.viewBeside(shelf?.shared ? { whose: 'shared' } : {}));

  useEffect(() => {
    setDestination(shelf && { shelf, taken });
  }, [shelf, taken, setDestination]);
  // (What was selected before isn't what is being added.)
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    end();
    dispatch({ type: 'start' });
    setChoosing(true);
    return () => {
      end();
      setDestination(undefined);
    };
  }, [dispatch, end, setDestination]);
  // Ticked before it was known that they are on the shelf.
  useEffect(() => {
    if (state.books.size && [...state.books.keys()].some((book) => taken.has(book)))
      dispatch({ type: 'remove', ids: [...taken] });
  }, [state.books, taken, dispatch]);

  // Added, or cancelled, also from an author's books on top of this.
  const navigation = useNavigation();
  const ended = choosing && !state.active;
  const gone = !!shelves.data && !shelves.isFetching && !shelf;
  useEffect(() => {
    if (!ended && !gone) return;
    if (gone) snack.show('This shelf isn’t here any more.');
    const { routes, index } = navigation.getState()!;
    const here = routes.findIndex((r) => r.name === 'choose');
    if (here > 0) router.dismiss(index! - here + 1);
  }, [ended, gone, navigation, snack]);

  if (!shelf || !destination)
    return (
      <View className="flex-1 bg-bg">
        <TopBar onBack={() => router.back()} />
        <ActivityIndicator className="pt-10" />
      </View>
    );
  return (
    <ViewBeside.Provider value={view}>
      <Library />
    </ViewBeside.Provider>
  );
}
