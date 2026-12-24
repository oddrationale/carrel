import { changeBookSelection, emptyBookSelection, type BookSummary } from '@carrel/client';
import { router, useFocusEffect } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import { BackHandler, type PressableProps } from 'react-native';

import { useOpensHere } from '@/offline/hooks';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

const Selection = createContext<ReturnType<typeof useSelectionState> | undefined>(undefined);

function useSelectionState() {
  const [state, dispatch] = useReducer(changeBookSelection, emptyBookSelection);
  const version = useRef(0);
  const end = useCallback(() => {
    version.current++;
    dispatch({ type: 'end' });
  }, []);
  useEffect(
    () => () => {
      version.current++;
    },
    [],
  );
  return useMemo(() => ({ state, dispatch, end, version }), [state, end]);
}

export function BookSelectionProvider({ children }: { children: ReactNode }) {
  const selection = useSelectionState();
  return <Selection.Provider value={selection}>{children}</Selection.Provider>;
}

export function useBookSelection() {
  return useContext(Selection);
}

export function useBookSelectionBack() {
  const selection = useBookSelection();
  const active = selection?.state.active;
  const end = selection?.end;
  useFocusEffect(
    useCallback(() => {
      if (!active || !end) return;
      const handler = BackHandler.addEventListener('hardwareBackPress', () => {
        end();
        return true;
      });
      return () => handler.remove();
    }, [active, end]),
  );
}

export function useBookPress(
  book: BookSummary | undefined,
  selectable: boolean,
  open?: () => void,
) {
  const selection = useBookSelection();
  const snack = useSnackbar();
  const { phone } = useSession();
  // (Without a connection there is nothing to do with several books. One can still finish choosing.)
  const here = useOpensHere(book?.id);
  const choosing = !!selection?.state.active;
  const enabled = !!(selectable && selection && book && (here === undefined || choosing));
  const active = enabled && choosing;
  const checked = active && selection.state.books.has(book.id);
  const choose = () => {
    if (enabled && !checked) selection.dispatch({ type: 'add', books: [book] });
  };
  const props: Pick<
    PressableProps,
    | 'accessibilityRole'
    | 'accessibilityState'
    | 'accessibilityActions'
    | 'onAccessibilityAction'
    | 'onPress'
    | 'onLongPress'
  > = {
    accessibilityRole: active ? 'checkbox' : 'button',
    accessibilityState: active ? { checked } : undefined,
    accessibilityActions:
      enabled && !active ? [{ name: 'selectBook', label: 'Select book' }] : undefined,
    onAccessibilityAction: enabled
      ? (event) => {
          if (event.nativeEvent.actionName === 'selectBook') choose();
        }
      : undefined,
    onLongPress: enabled ? choose : undefined,
    onPress: active
      ? () => selection.dispatch({ type: 'toggle', book })
      : (open ??
        (() => {
          if (!book) return;
          // (One that is only partly on this phone has its page all the same.)
          if (here !== false || phone.downloads.book(book.id))
            return router.push({ pathname: '/book/[id]', params: { id: book.id } });
          snack.show('This book needs a connection.');
          // (It may be back.)
          phone.catalog.refreshNow();
        })),
  };
  return { active, checked, here, props };
}
