import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import { changeBookSelection, emptyBookSelection, type BookSummary } from '@carrel/shared';

const Selection = createContext<ReturnType<typeof useSelectionState> | undefined>(undefined);
type BookOrder = { scope: string; items: readonly BookSummary[] };
const Order = createContext<BookOrder | undefined>(undefined);

function useSelectionState() {
  const [state, dispatch] = useReducer(changeBookSelection, emptyBookSelection);
  const anchor = useRef<{ book: string; scope: string } | undefined>(undefined);
  const version = useRef(0);
  const end = useCallback(() => {
    version.current++;
    anchor.current = undefined;
    dispatch({ type: 'end' });
  }, []);
  const select = useCallback((book: BookSummary, extend: boolean, order?: BookOrder) => {
    const previous = anchor.current;
    if (order) anchor.current = { book: book.id, scope: order.scope };
    if (extend && order && previous?.scope === order.scope) {
      const from = order.items.findIndex((item) => item.id === previous.book);
      const to = order.items.findIndex((item) => item.id === book.id);
      if (from >= 0 && to >= 0) {
        dispatch({
          type: 'add',
          books: order.items.slice(Math.min(from, to), Math.max(from, to) + 1),
        });
        return;
      }
    }
    dispatch({ type: 'toggle', book });
  }, []);
  useEffect(() => {
    if (!state.active) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      end();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [state.active, end]);
  useEffect(
    () => () => {
      version.current++;
    },
    [],
  );
  return useMemo(() => ({ state, dispatch, select, end, version }), [state, select, end]);
}

export function BookSelectionProvider({ children }: { children: ReactNode }) {
  const selection = useSelectionState();
  return <Selection.Provider value={selection}>{children}</Selection.Provider>;
}

export function useBookSelection() {
  return useContext(Selection);
}

export function BookSelectionOrder({
  items,
  scope = '',
  children,
}: {
  items: readonly BookSummary[];
  scope?: string;
  children: ReactNode;
}) {
  const id = useId();
  return <Order.Provider value={{ scope: `${id}:${scope}`, items }}>{children}</Order.Provider>;
}

export function useBookSelectionOrder() {
  return useContext(Order);
}
