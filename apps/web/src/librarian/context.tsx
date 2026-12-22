import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { chatToResume } from '@carrel/client';
import { api, qk } from '../lib/api';

/** What the panel shows. `key` changes when another conversation starts. */
export interface OpenChat {
  key: string;
  chatId?: string;
  book?: { id: string; title: string };
}
interface Librarian {
  on: boolean;
  name: string;
  chat: OpenChat | null;
  /** Open the latest chat about a book, or about the library when it is recent; else a new one. */
  ask: (book?: { id: string; title: string }) => void;
  show: (chat: Omit<OpenChat, 'key'>) => void;
  close: () => void;
  /** The open chat got its id (with its first message), so it can be opened again. */
  started: (key: string, chatId: string) => void;
}

const Ctx = createContext<Librarian>({
  on: false,
  name: 'Carrel',
  chat: null,
  ask: () => {},
  show: () => {},
  close: () => {},
  started: () => {},
});
export const useLibrarian = () => useContext(Ctx);

let keys = 0;

export function LibrarianProvider({ children }: { children: ReactNode }) {
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings });
  const on = settings.data?.librarian?.on ?? false;
  const name = settings.data?.librarianName ?? 'Carrel';
  const [chat, setChat] = useState<OpenChat | null>(null);

  const show = useCallback(
    (c: Omit<OpenChat, 'key'>) => setChat({ ...c, key: `chat-${++keys}` }),
    [],
  );
  const ask = useCallback(
    async (book?: { id: string; title: string }) => {
      const items = await api
        .chats(book ? { bookId: book.id } : {})
        .then((r) => r.items)
        .catch(() => []);
      const last = chatToResume(items, book?.id);
      show({ ...(last ? { chatId: last.id } : {}), ...(book ? { book } : {}) });
    },
    [show],
  );
  const value = useMemo(
    () => ({
      on,
      name,
      chat: on ? chat : null,
      ask: (b?: { id: string; title: string }) => void ask(b),
      show,
      close: () => setChat(null),
      started: (key: string, chatId: string) =>
        setChat((c) => (c?.key === key && c.chatId !== chatId ? { ...c, chatId } : c)),
    }),
    [on, name, chat, ask, show],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const Panel = lazy(() => import('./Panel'));

/** The panel beside the page on a wide screen, over it on a narrow one. */
export function LibrarianPanel() {
  const { chat } = useLibrarian();
  if (!chat) return null;
  return (
    <Suspense fallback={null}>
      <Panel chat={chat} />
    </Suspense>
  );
}

/** The sparkle at the end of a page's top bar. */
export function LibrarianButton() {
  const { on, name, ask, chat, close } = useLibrarian();
  if (!on) return null;
  return (
    <button
      type="button"
      className="iconbtn"
      aria-label={`Ask ${name}`}
      title={`Ask ${name}`}
      aria-expanded={!!chat}
      onClick={() => (chat ? close() : ask())}
      data-testid="librarian-button"
    >
      <Sparkles size={22} strokeWidth={1.75} />
    </button>
  );
}
