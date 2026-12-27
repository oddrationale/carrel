/**
 * Ask Carrel: the chat with Carrel's own agent. It is only loaded when it's opened, with LangGraph's client, which
 * brings the answers here as they are written, finds a running one again after a reload, and goes on after a lost
 * connection. It talks to Carrel only (`/api/v1/agent`).
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useStream } from '@langchain/react';
import type { BaseMessage } from '@langchain/core/messages';
import { ArrowUp, MessagesSquare, Plus, Square, Trash2 } from 'lucide-react';
import { API_LEVEL_HEADER } from '@carrel/client';
import type { Chat, ChatRun } from '@carrel/shared';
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
      title="Delete this chat?"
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
      <p className="break-words">“{chat.title || 'Chat'}” is permanently deleted.</p>
      {del.isError && (
        <p className="mt-3 text-danger" role="alert">
          {errorMessage(del.error)}
        </p>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------- one chat

const isPerson = (m: BaseMessage | undefined) => m?.getType() === 'human';
/** The model has written this, so far. Not a step in which it looks something up. */
const isAnswer = (m: BaseMessage | undefined): m is BaseMessage =>
  m?.getType() === 'ai' && !!m.text && !callsOf(m).length;
const callsOf = (m: BaseMessage | undefined) =>
  (m as (BaseMessage & { tool_calls?: { name: string }[] }) | undefined)?.tool_calls ?? [];
/** It runs a program on the chat's own computer (apps/agent/sandbox). */
const withFiles = (m: BaseMessage | undefined) => callsOf(m).some((c) => c.name === 'execute');

/** What went wrong, in words. Carrel's own answers have them; without one, nobody answered. */
function problemOf(error: unknown): { text: string; lost?: boolean } | undefined {
  if (!error) return;
  const { status, text, name, message } = error as Record<string, string | undefined>;
  if (status)
    try {
      return { text: JSON.parse(text!).error.message };
    } catch {
      return { text: 'Something went wrong. Try again.' };
    }
  if (name === 'agent_limit' || name === 'agent_failed') return { text: message! };
  return { text: 'Can’t reach the server. Check your connection and try again.', lost: true };
}

/** Carrel's own question before it does something, in Carrel's words. A yes counts for just this one. */
interface Question {
  /** Of the stop in the chat, and of the question in it */
  id: string;
  key: string;
  words: string;
  deletes: boolean;
}
function questionOf({ id, value }: { id?: string; value?: unknown }): Question[] {
  const {
    type,
    tool,
    arguments: args,
    requests,
  } = (value ?? {}) as {
    type?: string;
    tool?: string;
    arguments?: { restore?: boolean };
    requests?: Record<string, { message: string }>;
  };
  const [first] = type === 'mcp_elicitation' ? Object.entries(requests ?? {}) : [];
  const deletes = tool === 'delete_for_good' || (tool === 'move_to_trash' && !args?.restore);
  return id && first ? [{ id, key: first[0], words: first[1].message, deletes }] : [];
}
/** LangSmith has no access to the library for this person. */
const cantOpen = ({ value }: { value?: unknown }) =>
  (value as { type?: string } | undefined)?.type === 'credential_authorization_required';

async function fetchChat(url: string, init?: RequestInit) {
  // (LangGraph's client asks which version it talks to, and does without an answer.)
  if (url.endsWith('/agent/info')) return new Response(null, { status: 404 });
  // Whether an answer that broke off is still being written. Carrel only has a list of those.
  const [, runs, run] = /^(.*\/runs)\/([^/?]+)$/.exec(url) ?? [];
  const asks = run && run !== 'stream';
  const res = await fetch(asks ? `${runs}?status=running` : url, init);
  // Not Carrel, but something before it: Carrel is starting, say. As good as no connection.
  if (!res.headers.has(API_LEVEL_HEADER)) throw new TypeError('Failed to fetch');
  if (!asks || !res.ok) return res;
  const running = (await res.json()) as ChatRun[];
  return Response.json(running.find((r) => r.run_id === run) ?? { status: 'success' });
}

function OneChat({ chat: id, text: start }: { chat: string | null; text: string }) {
  const say = useSnack();
  const [text, setText] = useState(start);
  const [waits, setWaits] = useState(false);
  /** The words when Stop was pressed. LangSmith forgets those of a cut answer, so Carrel puts them back. */
  const read = useRef('');
  const stopping = useRef<Promise<unknown>>(Promise.resolve());
  /** Why the chat couldn't be loaded. LangGraph's client doesn't say. */
  const notLoaded = useRef<unknown>(undefined);

  const chat = useStream<{ messages: BaseMessage[] }>({
    apiUrl: `${location.origin}/api/v1/agent`,
    assistantId: 'carrel',
    threadId: id,
    onThreadId: (chat) => setAsking({ chat }),
    watchThread: false,
    queue: 'local',
    callerOptions: { maxRetries: 1 },
    maxReconnectAttempts: 20,
    onReconnect: () => setWaits(true),
    onConnected: () => setWaits(false),
    fetch: async (url, init) => {
      const stop = /\/threads\/([^/]+)\/runs\/[^/]+\/cancel/.exec(url as string);
      if (!stop) {
        await stopping.current;
        if (!(url as string).endsWith('/state')) return fetchChat(url as string, init);
        const res = await fetchChat(url as string, init).catch((e) => {
          notLoaded.current = e;
          throw e;
        });
        // (One that isn't there yet has nothing to load.)
        const { ok, status } = res;
        notLoaded.current = !ok && status !== 404 && { status, text: await res.clone().text() };
        return res;
      }
      stopping.current = api.stopChat(stop[1]!, read.current).catch((e) => say(errorMessage(e)));
      await stopping.current;
      return Response.json({});
    },
  });
  const now = useRef(chat);
  now.current = chat;
  const { messages, isLoading } = chat;
  const last = messages.at(-1);
  /** What went wrong before the chat was loaded again, and with that. */
  const [over, setOver] = useState<{ before: unknown; now: unknown }>();
  const load = async (before: unknown) => {
    notLoaded.current = undefined;
    await chat.hydrate();
    setOver({ before, now: notLoaded.current });
  };
  const wrong = over && chat.error === over.before ? over.now : chat.error;
  const problem = isLoading ? undefined : problemOf(wrong);

  const open = isLoading || problem ? [] : chat.interrupts;
  // (One at a time: a No ends the others too, and the agent calls again what is still wanted.)
  const questions = open.flatMap(questionOf).slice(0, 1);
  /** The last thing they sent is a Yes or No */
  const replied = useRef(false);
  const reply = (q: Question, action: 'accept' | 'decline') => {
    atEnd.current = true;
    replied.current = true;
    setOver(undefined);
    const responses = { [q.key]: { action } };
    chat
      .respond({ responses }, { interruptId: q.id })
      // (Then the question shows again, if it's still open.)
      .catch((e: unknown) => (say(problemOf(e)!.text), load(e)));
  };

  const send = (content: string) => {
    atEnd.current = true;
    replied.current = false;
    setOver(undefined);
    void chat.submit({ messages: [{ type: 'human', content }] as never });
  };
  const stop = () => {
    read.current = isAnswer(last) ? last.text : '';
    void chat.stop();
  };
  /**
   * What the server has comes first: the message may have arrived, and its answer too. Once Carrel has asked something,
   * the message isn't sent again: the agent would start anew, and could do what they said no to.
   */
  const again = async () => {
    const asked = messages.findLast(isPerson);
    await load(chat.error);
    const { messages: there, isLoading: goesOn, interrupts } = now.current;
    if (notLoaded.current || replied.current || interrupts.length) return;
    const at = there.findIndex((m) => m.id === asked?.id);
    if (!asked || goesOn || (at >= 0 && isAnswer(there.slice(at).at(-1)))) return;
    setOver(undefined);
    await now.current.submit({
      messages: [{ type: 'human', id: asked.id, content: asked.text }] as never,
    });
  };
  const goOn = useRef(again);
  goOn.current = again;
  useEffect(() => {
    if (!problem?.lost) return;
    const back = () => void goOn.current();
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [problem?.lost]);

  // The last line stays in sight, unless one has scrolled up to read.
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  });

  /** For a screen reader: the answer in one piece, when it's there. */
  const answer = useRef<HTMLDivElement>(null);
  const [heard, setHeard] = useState('');
  const [wrote, setWrote] = useState(isLoading);
  useEffect(() => {
    if (wrote && !isLoading) setHeard(answer.current?.innerText ?? '');
    setWrote(isLoading);
  }, [wrote, isLoading]);
  const doing = waits
    ? 'Waiting for connection…'
    : isAnswer(last)
      ? ''
      : isPerson(last)
        ? 'Thinking…'
        : withFiles(messages.findLast((m) => m.getType() === 'ai'))
          ? 'Working with files…'
          : 'Working…';

  if (chat.isThreadLoading) return <Waiting />;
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
                <div key={m.id ?? i} ref={m === last ? answer : undefined}>
                  <span className="sr-only">Carrel: </span>
                  <Markdown text={m.text} link={AnswerLink} />
                </div>
              )
            ),
          )}
          {questions.map((q) => (
            <div
              key={q.key}
              className="flex flex-col gap-3 rounded-[16px] border border-border p-4"
            >
              <p id={q.key} role="alert" className="break-words whitespace-pre-line">
                {q.words}
              </p>
              <div className="flex gap-3">
                <button
                  type="button"
                  className="btn"
                  aria-describedby={q.key}
                  onClick={() => reply(q, 'decline')}
                >
                  No
                </button>
                <button
                  type="button"
                  className={`btn ${q.deletes ? 'btn-danger-outline' : 'btn-primary'}`}
                  aria-describedby={q.key}
                  onClick={() => reply(q, 'accept')}
                >
                  Yes
                </button>
              </div>
            </div>
          ))}
          <p role="status" className={isLoading && doing ? 'text-text-muted' : 'sr-only'}>
            {isLoading ? doing : heard}
          </p>
          {problem ? (
            <div role="alert" className="flex flex-col items-start gap-3">
              <p>{problem.text}</p>
              <button type="button" className="btn btn-sm" onClick={() => void again()}>
                Try again
              </button>
            </div>
          ) : (
            open.some(cantOpen) && (
              <p role="alert">
                Ask Carrel can’t open your library. Turn it off and on again in Settings.
              </p>
            )
          )}
        </div>
      </div>
      <form
        className="mx-auto w-full max-w-[752px] flex-none px-4 pb-[calc(16px+var(--safe-bottom))]"
        onSubmit={(e) => {
          e.preventDefault();
          if (isLoading || !text.trim()) return;
          send(text.trim());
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
          {isLoading ? (
            <button type="button" className="iconbtn iconbtn-sm" aria-label="Stop" onClick={stop}>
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
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    // (A model can write one that isn't an address, such as https://[.)
    return children;
  }
  // (By its path: a server can have another address than the one this page was opened at.)
  if (/^\/(read|listen|books|study\/decks)\/[0-9a-f-]{36}(\/|$)/.test(url.pathname)) {
    const to = url.pathname + url.search;
    return (
      <a
        href={to}
        className="text-primary underline"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          router.history.push(to);
        }}
      >
        {children}
      </a>
    );
  }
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
      ({url.host || url.pathname})
    </>
  );
}
