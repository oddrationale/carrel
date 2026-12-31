/**
 * Ask Carrel: the chat with Carrel's own agent. It is only loaded when it's opened, with LangGraph's client
 * (`@carrel/client/chat`).
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Flag, MessagesSquare, Plus, Square, Trash2 } from 'lucide-react';
import { answerEnds, answerLink, isPerson, useChat, type ChatQuestion } from '@carrel/client/chat';
import { REPORT_WORDS, type Chat } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { setAsking, showChat, useAsking } from '../lib/ask';
import { ago } from '../lib/format';
import { Dialog } from './Dialog';
import { Markdown } from './Markdown';
import { useSnack } from './Snackbar';
import { Spinner } from './ui';

export default function AskCarrel({
  heading: Heading,
  before,
  after,
}: {
  heading: 'h1' | 'h2';
  /** Its way out, before the title or at the end */
  before?: ReactNode;
  after?: ReactNode;
}) {
  const { chat, text, n } = useAsking();
  const [list, setList] = useState(false);
  const show = (id: string | null) => (showChat(id), setList(false));
  // (Something else was opened from a book.)
  useEffect(() => setList(false), [n]);
  return (
    <>
      <header className="flex flex-none items-center gap-1 border-b border-border py-1 pr-1 pl-2">
        {before}
        <Heading className="min-w-0 flex-1 truncate px-2 text-heading">Ask Carrel</Heading>
        <button
          type="button"
          className="iconbtn"
          aria-label="Chats"
          title="Chats"
          aria-pressed={list}
          onClick={() => setList(!list)}
        >
          <MessagesSquare size={22} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="iconbtn"
          aria-label="New chat"
          title="New chat"
          onClick={() => show(null)}
        >
          <Plus size={22} strokeWidth={1.75} />
        </button>
        {after}
      </header>
      {list ? <Chats current={chat} onShow={show} /> : <OneChat key={n} chat={chat} text={text} />}
    </>
  );
}

// ---------------------------------------------------------------------------- the list

function Chats({ current, onShow }: { current: string | null; onShow: (id: string) => void }) {
  const chats = useQuery({ queryKey: qk.chats, queryFn: api.chats, staleTime: 0 });
  const [gone, setGone] = useState<Chat | null>(null);
  if (chats.isPending) return <Waiting />;
  const items = chats.data?.items ?? [];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      {!items.length && (
        <p className="px-4 py-6 text-text-muted" role={chats.isError ? 'alert' : undefined}>
          {chats.isError ? errorMessage(chats.error) : 'No chats.'}
        </p>
      )}
      <ul aria-label="Chats">
        {items.map((c) => (
          <li key={c.id} className="flex items-center">
            <button
              type="button"
              className="row min-w-0 flex-1"
              aria-current={c.id === current || undefined}
              onClick={() => onShow(c.id)}
            >
              <span className="grow">
                <span className="truncate">{c.title || 'Chat'}</span>
                <span className="text-caption text-text-muted">
                  {c.busy ? 'Answering…' : ago(c.updatedAt)}
                </span>
              </span>
            </button>
            <button
              type="button"
              className="iconbtn text-text-muted"
              aria-label={`Delete “${c.title || 'Chat'}”`}
              onClick={() => setGone(c)}
            >
              <Trash2 size={20} strokeWidth={1.75} />
            </button>
          </li>
        ))}
      </ul>
      {gone && <DeleteChat chat={gone} current={current} onClose={() => setGone(null)} />}
    </div>
  );
}

function DeleteChat({
  chat,
  current,
  onClose,
}: {
  chat: Chat;
  current: string | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: () => api.deleteChat(chat.id),
    onSuccess: async () => {
      if (chat.id === current) setAsking({ chat: null });
      await qc.invalidateQueries({ queryKey: qk.chats });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={
        chat.title ? `Permanently delete chat “${chat.title}”?` : 'Permanently delete this chat?'
      }
      width={440}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} data-autofocus>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger-outline"
            disabled={del.isPending}
            onClick={() => del.mutate()}
          >
            Delete
          </button>
        </>
      }
    >
      {del.isError && (
        <p className="text-danger" role="alert">
          {errorMessage(del.error)}
        </p>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------- one chat

function OneChat({ chat: id, text: start }: { chat: string | null; text: string }) {
  const say = useSnack();
  const [text, setText] = useState(start);
  const { messages, isAnswering, doing, problem, question, ...chat } = useChat({
    baseUrl: location.origin,
    fetch: (url, init) => fetch(url, init),
    id,
    onId: (chat) => setAsking({ chat }),
    stopChat: (id, words) => api.stopChat(id, words).catch((e) => say(errorMessage(e))),
    say,
    whenBack: (back) => {
      window.addEventListener('online', back);
      return () => window.removeEventListener('online', back);
    },
  });
  const last = messages.at(-1);
  const navigate = useNavigate();
  const ends = answerEnds(messages, isAnswering || !!question);
  const report = () =>
    void navigate({
      to: '/settings/report',
      state: { reportAbout: REPORT_WORDS.aboutAnswer },
      // (From the report page itself, Back still leaves it.)
      replace: location.pathname === '/settings/report',
    });
  const reply = (q: ChatQuestion, action: 'accept' | 'decline') => {
    atEnd.current = true;
    chat.reply(q, action);
  };

  // The last line stays in sight, unless one has scrolled up to read.
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  });

  /** For a screen reader: the answer in one piece, when it's there. */
  const answer = useRef<HTMLDivElement>(null);
  const [heard, setHeard] = useState('');
  const [wrote, setWrote] = useState(isAnswering);
  useEffect(() => {
    if (wrote && !isAnswering) setHeard(answer.current?.innerText ?? '');
    setWrote(isAnswering);
  }, [wrote, isAnswering]);
  if (chat.isLoading) return <Waiting />;
  return (
    <>
      <div
        ref={box}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
        onScroll={({ currentTarget: b }) => {
          atEnd.current = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
        }}
        // (So that the keyboard can scroll it.)
        tabIndex={0}
        role="group"
        aria-label="Messages"
        data-testid="ask-messages"
      >
        <div className="mx-auto flex max-w-[720px] flex-col gap-4">
          {messages.map((m, i) =>
            isPerson(m) ? (
              <p
                key={m.id ?? i}
                className="ml-8 self-end rounded-[16px] bg-tonal px-4 py-2 break-words whitespace-pre-wrap"
              >
                <span className="sr-only">You: </span>
                {m.text}
              </p>
            ) : (
              m.getType() === 'ai' &&
              m.text && (
                <div key={m.id ?? i} className="flex flex-col items-start">
                  <div ref={m === last ? answer : undefined} className="self-stretch">
                    <span className="sr-only">Carrel: </span>
                    <Markdown text={m.text} link={AnswerLink} />
                  </div>
                  {ends.has(m) && (
                    <button
                      type="button"
                      className="iconbtn -ml-3.5 text-text-muted"
                      aria-label={REPORT_WORDS.title}
                      title={REPORT_WORDS.title}
                      onClick={report}
                    >
                      <Flag size={18} strokeWidth={1.75} />
                    </button>
                  )}
                </div>
              )
            ),
          )}
          {question && (
            <div className="flex flex-col gap-3 rounded-[16px] border border-border p-4">
              <p id={question.key} role="alert" className="break-words whitespace-pre-line">
                {question.words}
              </p>
              <div className="flex gap-3">
                <button
                  type="button"
                  className="btn"
                  aria-describedby={question.key}
                  onClick={() => reply(question, 'decline')}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={`btn ${question.deletes ? 'btn-danger-outline' : 'btn-primary'}`}
                  aria-describedby={question.key}
                  onClick={() => reply(question, 'accept')}
                >
                  {question.action}
                </button>
              </div>
            </div>
          )}
          <p role="status" className={doing ? 'text-text-muted' : 'sr-only'}>
            {isAnswering ? doing : heard}
          </p>
          {problem && (
            <div role="alert" className="flex flex-col items-start gap-3">
              <p>{problem}</p>
              {chat.canTryAgain && (
                <button type="button" className="btn btn-sm" onClick={() => void chat.again()}>
                  Try again
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <form
        className="mx-auto w-full max-w-[752px] flex-none px-4 pb-[calc(16px+var(--safe-bottom))]"
        onSubmit={(e) => {
          e.preventDefault();
          if (isAnswering || !text.trim()) return;
          atEnd.current = true;
          chat.send(text.trim());
          setText('');
        }}
      >
        <div className="flex items-end gap-1 rounded-[24px] bg-surface-2 py-1 pr-1 pl-4 focus-within:outline-2 focus-within:outline-focus">
          <textarea
            className="field-sizing-content max-h-40 min-h-10 flex-1 resize-none bg-transparent py-2 text-body outline-none"
            rows={1}
            aria-label="Message"
            placeholder="Ask about your books"
            enterKeyHint="send"
            maxLength={20_000}
            value={text}
            // (On a phone the keyboard would cover the chat.)
            ref={(el) => {
              if (el && !focused.has(el) && matchMedia('(pointer: fine)').matches) {
                focused.add(el);
                el.focus();
                el.setSelectionRange(el.value.length, el.value.length);
              }
            }}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }}
          />
          {isAnswering ? (
            <button
              type="button"
              className="iconbtn iconbtn-sm"
              aria-label="Stop"
              onClick={chat.stop}
            >
              <Square size={16} fill="currentColor" />
            </button>
          ) : (
            <button
              type="submit"
              className="iconbtn iconbtn-sm !bg-primary-fill !text-on-primary-fill"
              aria-label="Send"
              disabled={!text.trim()}
            >
              <ArrowUp size={20} />
            </button>
          )}
        </div>
      </form>
    </>
  );
}
const focused = new WeakSet<Element>();

const Waiting = () => (
  <div className="flex flex-1 items-center justify-center text-text-muted">
    <Spinner />
  </div>
);

/** A link in an answer. Carrel's own open here; of any other it shows where it goes, and only a click opens it. */
function AnswerLink({ href, children }: { href: string; children: ReactNode }) {
  const router = useRouter();
  const link = answerLink(href);
  if (!link) return children;
  if ('path' in link)
    return (
      <a
        href={link.path}
        className="text-primary underline"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          router.history.push(link.path);
        }}
      >
        {children}
      </a>
    );
  return (
    <>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="text-primary underline"
      >
        {children}
      </a>{' '}
      ({link.host})
    </>
  );
}
