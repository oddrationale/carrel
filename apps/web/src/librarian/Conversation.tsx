import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Sparkles,
  Square,
} from 'lucide-react';
import {
  ChatSession,
  chatSuggestions,
  hideOpenLink,
  shortTitle,
  shownSteps,
  type ChatApproval,
  type ChatMessage,
  type ChatStep,
} from '@carrel/client';
import { api, errorMessage, qk } from '../lib/api';
import { Markdown } from '../components/Markdown';
import { useSnack } from '../components/Snackbar';
import { EmptyState, Spinner } from '../components/ui';
import { ScopeLine } from './ScopeLine';
import { useLibrarian, type OpenChat } from './context';

function useChat(chat: OpenChat) {
  const qc = useQueryClient();
  const { started } = useLibrarian();
  const [session] = useState(
    () =>
      new ChatSession(api, chat, (s) => {
        void qc.invalidateQueries({ queryKey: qk.allChats });
        if (s.id) started(chat.key, s.id);
        if (s.phase !== 'ready') return;
        // It may have added cards or notes, and it cost something.
        for (const queryKey of [['study'], ['library'], qk.settings, qk.memory])
          void qc.invalidateQueries({ queryKey });
      }),
  );
  const state = useSyncExternalStore(session.subscribe, session.getState);
  useEffect(() => {
    void session.open();
    const wake = () => {
      if (document.visibilityState === 'visible' && session.getState().phase === 'running')
        void session.open();
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      session.close();
    };
  }, [session]);
  return { session, state };
}

export function Conversation({
  chat,
  header,
}: {
  chat: OpenChat;
  header: (sub: ReactNode) => ReactNode;
}) {
  const { name } = useLibrarian();
  const { session, state } = useChat(chat);
  const say = useSnack();
  const navigate = useNavigate();
  const about = state.book ?? chat.book;
  const detail = useQuery({
    queryKey: qk.book(about?.id ?? ''),
    queryFn: () => api.book(about!.id),
    enabled: !!about,
  });
  // The librarian may have just changed the title.
  const book = useMemo(
    () => about && { id: about.id, title: detail.data?.title ?? about.title },
    [about, detail.data?.title],
  );
  const [protect, setProtect] = useState<boolean>();
  const running = state.phase === 'running';
  const last = state.messages.at(-1);

  const openCite = useCallback(
    async (code: string, quotes: string[]) => {
      try {
        const c = await api.citation(code, quotes);
        if (c.audioMs !== undefined)
          await navigate({
            to: '/listen/$editionId',
            params: { editionId: c.editionId },
            search: { at: c.audioMs },
          });
        else
          await navigate({
            to: '/read/$editionId',
            params: { editionId: c.editionId },
            search: { href: c.href, q: c.phrase },
          });
      } catch (e) {
        say(errorMessage(e));
      }
    },
    [navigate, say],
  );
  const act = (work: Promise<void>) => void work.catch((e) => say(errorMessage(e)));

  // Keep to the end while it is written, unless the reader scrolled up.
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [state.messages, state.approval]);

  const suggestions = useMemo(() => {
    if (!book) return chatSuggestions({});
    const b = detail.data;
    if (!b) return [];
    const furthest = b.furthest ?? 0;
    return chatSuggestions({
      book: {
        started: furthest > 0,
        finished: furthest >= 0.98,
        hasText: b.editions.some((e) => e.format === 'epub' || e.hasTranscript),
      },
    });
  }, [book, detail.data]);

  const send = async (text: string) => {
    stick.current = true;
    await session.send(text);
  };

  return (
    <>
      {header(
        <ScopeLine
          {...(book ? { book } : {})}
          protect={protect ?? state.spoilerProtection ?? detail.data?.spoilerProtection}
          onProtect={setProtect}
        />,
      )}
      <div
        ref={box}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-5"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {state.phase === 'loading' ? (
          <div className="flex justify-center py-10 text-text-muted">
            <Spinner />
          </div>
        ) : state.phase === 'failed' ? (
          <EmptyState
            title="This chat couldn’t be loaded"
            action={
              state.offline && (
                <button type="button" className="btn" onClick={() => void session.open()}>
                  Try again
                </button>
              )
            }
          >
            {state.offline
              ? 'Can’t reach your server. Check the connection.'
              : 'It may have been deleted.'}
          </EmptyState>
        ) : state.messages.length === 0 ? (
          <div className="flex min-h-full flex-col justify-end gap-6">
            <EmptyState
              icon={<Sparkles size={26} strokeWidth={1.75} />}
              title={`Ask ${name} about ${book ? shortTitle(book.title) : 'your books'}`}
            >
              {book && protect !== false && detail.data?.spoilerProtection !== false
                ? 'Answers cite the book and stay within what you’ve read.'
                : 'Answers cite the book they come from.'}
            </EmptyState>
            <ul className="card divide-y divide-border overflow-hidden">
              {suggestions.map((s) => (
                <li key={s}>
                  <button
                    type="button"
                    className="row !rounded-none"
                    onClick={() => act(send(s))}
                    data-testid="suggestion"
                  >
                    <span className="grow text-body">{s}</span>
                    <ChevronRight size={20} className="text-text-muted" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="flex flex-col gap-6" role="log" aria-live="polite" aria-busy={running}>
            {state.messages.map((m, i) =>
              m.role === 'user' ? (
                <p
                  key={m.id}
                  className="max-w-[85%] self-end rounded-[20px] rounded-br-[6px] bg-surface-2 px-4 py-2.5 text-body break-words whitespace-pre-wrap"
                >
                  {m.text}
                </p>
              ) : (
                <Answer
                  key={m.id}
                  m={m}
                  name={name}
                  onCite={(c, q) => void openCite(c, q)}
                  {...(i === state.messages.length - 1 && !running && !state.approval
                    ? { onRetry: () => act(session.retry()) }
                    : {})}
                />
              ),
            )}
            {state.approval && (
              <Approval
                approval={state.approval}
                onAnswer={(yes) => act(session.answer(state.approval!.actions.map(() => yes)))}
              />
            )}
            {running && state.offline && (
              <p className="text-caption text-text-muted" role="status">
                Can’t reach your server. The answer goes on there; this picks it up again.
              </p>
            )}
          </div>
        )}
      </div>
      <Composer
        placeholder={`Ask about ${book ? shortTitle(book.title) : 'your books'}`}
        running={running}
        disabled={state.phase === 'loading' || state.phase === 'failed'}
        onSend={send}
        onStop={() => act(session.stop())}
        // A phone's keyboard would cover the suggestions.
        focus={!last && window.matchMedia('(min-width: 1024px)').matches}
      />
    </>
  );
}

function Answer({
  m,
  name,
  onCite,
  onRetry,
}: {
  m: ChatMessage;
  name: string;
  onCite: (code: string, quotes: string[]) => void;
  onRetry?: () => void;
}) {
  const running = m.status === 'running';
  return (
    <article className="flex flex-col gap-2" data-testid="answer" data-status={m.status}>
      <p className="flex items-center gap-1.5 text-caption font-medium text-primary">
        <Sparkles size={16} strokeWidth={2} aria-hidden /> {name}
      </p>
      <Steps steps={m.steps} running={running} hasText={!!m.text} />
      {m.text && <Markdown text={running ? hideOpenLink(m.text) : m.text} onCite={onCite} />}
      {(m.status === 'failed' || m.status === 'stopped') && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-muted">
          {m.status === 'failed' && (
            <CircleAlert size={18} className="flex-none text-danger" aria-hidden />
          )}
          <span className="min-w-0 flex-1">
            {m.status === 'failed' ? (m.error?.message ?? 'Something went wrong.') : 'Stopped.'}
          </span>
          {onRetry && (
            <button type="button" className="btn btn-sm btn-text" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
      )}
    </article>
  );
}

/** What it looked up: one line while it works, and a list to open afterwards. */
function Steps({
  steps,
  running,
  hasText,
}: {
  steps: ChatStep[];
  running: boolean;
  hasText: boolean;
}) {
  const [open, setOpen] = useState(false);
  const list = shownSteps(steps);
  const now = list.at(-1);
  if (running && !hasText)
    return (
      <p className="flex items-center gap-2 text-caption text-text-muted" role="status">
        <Spinner className="!h-4 !w-4 flex-none" label="" />
        <span className="truncate">{now?.label ?? 'Thinking'}</span>
      </p>
    );
  if (!now) return null;
  if (list.length === 1)
    return <p className="truncate text-caption text-text-muted">{now.label}</p>;
  return (
    <div className="text-caption text-text-muted">
      <button
        type="button"
        className="flex max-w-full items-center gap-1 hover:text-text"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="truncate">{open ? 'What it did' : now.label}</span>
        {!open && <span className="flex-none">and {list.length - 1} more</span>}
        <ChevronDown
          size={16}
          className={`flex-none transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <ul className="mt-1 flex flex-col gap-1">
          {list.map((s) => (
            <li key={s.id} className="flex gap-2">
              {s.status === 'failed' ? (
                <CircleAlert size={16} className="mt-0.5 flex-none" aria-label="Didn’t work" />
              ) : (
                <Check size={16} className="mt-0.5 flex-none" aria-hidden />
              )}
              <span className="min-w-0 break-words">{s.label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Approval({
  approval,
  onAnswer,
}: {
  approval: ChatApproval;
  onAnswer: (yes: boolean) => void;
}) {
  return (
    <section
      className="tonal-card flex flex-col gap-4 p-4"
      aria-label="Waiting for your answer"
      data-testid="approval"
    >
      {approval.actions.map((a, i) => (
        <div key={i} className="flex flex-col gap-2">
          <h3 className="text-body-strong">{a.title}</h3>
          {a.details.length > 0 && (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-caption">
              {a.details.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-text-muted">{k}</dt>
                  <dd className="clamp3 m-0 break-words">{v}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      ))}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn btn-sm" onClick={() => onAnswer(false)}>
          Don’t
        </button>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => onAnswer(true)}>
          Go ahead
        </button>
      </div>
    </section>
  );
}

function Composer({
  placeholder,
  running,
  disabled,
  onSend,
  onStop,
  focus,
}: {
  placeholder: string;
  running: boolean;
  disabled: boolean;
  onSend: (text: string) => Promise<void>;
  onStop: () => void;
  focus: boolean;
}) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const say = useSnack();
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);
  const submit = async () => {
    const words = text.trim();
    if (!words || running || disabled) return;
    setText('');
    try {
      await onSend(words);
    } catch (e) {
      setText((t) => t || words);
      say(errorMessage(e));
    }
  };
  return (
    <form
      className="flex flex-none items-end gap-2 border-t border-border p-3"
      style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <textarea
        ref={ref}
        rows={1}
        className="min-h-12 flex-1 resize-none rounded-[24px] border-0 bg-surface-2 px-4 py-3 text-body text-text outline-none placeholder:text-text-muted focus:outline-2 focus:outline-focus"
        aria-label={placeholder}
        placeholder={placeholder}
        value={text}
        maxLength={20_000}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
        data-testid="ask-box"
      />
      {running ? (
        <button type="button" className="playbtn h-12 w-12" aria-label="Stop" onClick={onStop}>
          <Square size={16} fill="currentColor" />
        </button>
      ) : (
        <button
          type="submit"
          className="playbtn h-12 w-12 disabled:opacity-45"
          aria-label="Send"
          disabled={!text.trim() || disabled}
        >
          <ArrowUp size={22} />
        </button>
      )}
    </form>
  );
}
