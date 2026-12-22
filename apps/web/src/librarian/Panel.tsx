import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, History, Plus, Search, Sparkles, Trash2, X } from 'lucide-react';
import { groupChats, type Chat } from '@carrel/client';
import { api, errorMessage, qk } from '../lib/api';
import { Dialog } from '../components/Dialog';
import { useSnack } from '../components/Snackbar';
import { EmptyState, Spinner } from '../components/ui';
import { Conversation } from './Conversation';
import { useLibrarian, type OpenChat } from './context';

export default function Panel({ chat }: { chat: OpenChat }) {
  const { close, show, name } = useLibrarian();
  const [view, setView] = useState<'chat' | 'history'>('chat');
  const ref = useRef<HTMLElement>(null);

  useEffect(() => setView('chat'), [chat.key]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && ref.current?.contains(document.activeElement)) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  return (
    <aside
      ref={ref}
      aria-label={name}
      data-testid="librarian"
      className="fixed inset-0 z-40 flex flex-col bg-bg lg:left-auto lg:w-[420px] lg:border-l lg:border-border lg:shadow-lg xl:sticky xl:inset-auto xl:top-0 xl:z-20 xl:h-dvh xl:w-[440px] xl:flex-none xl:shadow-none"
    >
      {view === 'history' ? (
        <ChatHistory
          onBack={() => setView('chat')}
          onOpen={(c) => show({ chatId: c.id, ...(c.book ? { book: c.book } : {}) })}
          onDeleted={(id) => {
            if (id === chat.chatId) show(chat.book ? { book: chat.book } : {});
            setView('history');
          }}
        />
      ) : (
        <Conversation
          key={chat.key}
          chat={chat}
          header={(sub) => (
            <header className="flex flex-none items-center gap-1 border-b border-border px-2 py-2">
              <button type="button" className="iconbtn" aria-label="Close" onClick={close}>
                <X size={22} />
              </button>
              <div className="min-w-0 flex-1 px-1">
                <h2 className="truncate text-body-strong">{name}</h2>
                {sub}
              </div>
              <button
                type="button"
                className="iconbtn"
                aria-label="Earlier chats"
                title="Earlier chats"
                onClick={() => setView('history')}
              >
                <History size={22} strokeWidth={1.75} />
              </button>
              <button
                type="button"
                className="iconbtn"
                aria-label="New chat"
                title="New chat"
                onClick={() => show(chat.book ? { book: chat.book } : {})}
              >
                <Plus size={22} strokeWidth={1.75} />
              </button>
            </header>
          )}
        />
      )}
    </aside>
  );
}

const when = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
};

function ChatHistory({
  onBack,
  onOpen,
  onDeleted,
}: {
  onBack: () => void;
  onOpen: (c: Chat) => void;
  onDeleted: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const [doomed, setDoomed] = useState<Chat | null>(null);
  const query = q.trim();
  const chats = useQuery({
    queryKey: qk.chats(query),
    queryFn: () => api.chats(query ? { q: query } : {}),
    placeholderData: (old) => old,
    staleTime: 0,
  });
  const qc = useQueryClient();
  const say = useSnack();
  const groups = groupChats(chats.data?.items ?? []);
  const remove = async (c: Chat) => {
    setDoomed(null);
    try {
      await api.deleteChat(c.id);
      onDeleted(c.id);
      await qc.invalidateQueries({ queryKey: qk.allChats });
    } catch (e) {
      say(errorMessage(e));
    }
  };
  return (
    <>
      <header className="flex flex-none items-center gap-1 px-2 py-2">
        <button type="button" className="iconbtn" aria-label="Back to the chat" onClick={onBack}>
          <ArrowLeft size={22} />
        </button>
        <h2 className="px-1 text-body-strong">Chats</h2>
      </header>
      <div className="px-4 pb-2">
        <div className="searchfield">
          <Search size={20} aria-hidden />
          <input
            type="search"
            aria-label="Search chats"
            placeholder="Search chats"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6" data-testid="chat-history">
        {chats.isPending ? (
          <div className="flex justify-center py-10 text-text-muted">
            <Spinner />
          </div>
        ) : chats.isError ? (
          <EmptyState title="Chats couldn’t be loaded">{errorMessage(chats.error)}</EmptyState>
        ) : groups.length === 0 ? (
          <EmptyState
            icon={<Sparkles size={26} strokeWidth={1.75} />}
            title={query ? 'No chats match' : 'No chats yet'}
          />
        ) : (
          groups.map((g) => (
            <section key={g.title} aria-label={g.title}>
              <h3 className="group-label !pt-4">{g.title}</h3>
              <ul className="-mx-2">
                {g.items.map((c) => (
                  <li key={c.id} className="flex items-center">
                    <button
                      type="button"
                      className="row min-w-0 flex-1 !px-2"
                      onClick={() => onOpen(c)}
                    >
                      <span className="grow">
                        <span className="truncate text-body">{c.title}</span>
                        <span className="truncate text-caption text-text-muted">
                          {[c.book?.title, c.running ? 'Answering…' : when(c.lastActivityAt)]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="iconbtn iconbtn-sm text-text-muted"
                      aria-label={`Delete “${c.title}”`}
                      onClick={() => setDoomed(c)}
                    >
                      <Trash2 size={18} strokeWidth={1.75} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
      <Dialog
        open={!!doomed}
        onClose={() => setDoomed(null)}
        title="Delete this chat?"
        footer={
          <>
            <button type="button" className="btn" onClick={() => setDoomed(null)}>
              Keep it
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={() => doomed && void remove(doomed)}
            >
              Delete
            </button>
          </>
        }
      >
        <p className="text-body text-text-muted">
          “{doomed?.title}” will be gone. Flashcards and notes made in it stay.
        </p>
      </Dialog>
    </>
  );
}
