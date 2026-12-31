/**
 * One chat with Carrel's own agent, for the web app and the Android app (`@carrel/client/chat`, so that what doesn't
 * show it doesn't load it). LangGraph's client brings the answers as they are written, finds a running one again, and
 * goes on after a lost connection. It talks to Carrel only (`/api/v1/agent`).
 */
import type { BaseMessage } from '@langchain/core/messages';
import { useChannelEffect, useStream } from '@langchain/react';
import type { ChatRun } from '@carrel/shared';
import { useEffect, useRef, useState } from 'react';
import { API_LEVEL_HEADER } from './index.js';

export const isPerson = (m: BaseMessage | undefined) => m?.getType() === 'human';
/** The model has written this, so far. Not a step in which it looks something up. */
export const isAnswer = (m: BaseMessage | undefined): m is BaseMessage =>
  m?.getType() === 'ai' && !!m.text && !callsOf(m).length;
/**
 * The last words of each answer, where what can be done with an answer goes. None for one still being written.
 */
export function answerEnds(messages: BaseMessage[], unfinished: boolean): Set<BaseMessage> {
  const ends = new Set<BaseMessage>();
  let last: BaseMessage | undefined;
  for (const m of messages) {
    if (isPerson(m)) {
      if (last) ends.add(last);
      last = undefined;
    } else if (m.getType() === 'ai' && m.text) last = m;
  }
  if (last && !unfinished) ends.add(last);
  return ends;
}
const callsOf = (m: BaseMessage | undefined) =>
  (m as (BaseMessage & { tool_calls?: { name: string }[] }) | undefined)?.tool_calls ?? [];
/** It runs a program on the chat's own computer (apps/agent/sandbox). */
const withFiles = (m: BaseMessage | undefined) => callsOf(m).some((c) => c.name === 'execute');

interface Audio {
  work: 'narrate' | 'transcribe';
  percent: number;
}
interface Problem {
  text: string;
  /** Nobody answered. The answer can still be on its way. */
  lost?: boolean;
  /** The agent stopped, so there won't be an answer. */
  ended?: boolean;
}
const FAILED = { name: 'agent_failed', message: 'Something went wrong. Try again.' };

/** What went wrong, in words. Carrel's own answers have them; without one, nobody answered. */
function problemOf(error: unknown): Problem | undefined {
  if (!error) return;
  const { status, text, name, message } = error as Record<string, string | undefined>;
  if (status)
    try {
      return { text: JSON.parse(text!).error.message };
    } catch {
      return { text: FAILED.message };
    }
  if (name === 'agent_limit' || name === 'agent_failed') return { text: message!, ended: true };
  return { text: 'Can’t reach the server. Check your connection.', lost: true };
}

/** Carrel's own question before it does something, in Carrel's words. A yes counts for just this one. */
export interface ChatQuestion {
  /** Of the stop in the chat, and of the question in it */
  id: string;
  key: string;
  words: string;
  /** What the button for yes says */
  action: string;
  deletes: boolean;
}
interface ToolArguments {
  restore?: boolean;
  shared?: boolean;
  book_ids?: string[];
  work?: 'narrate' | 'transcribe';
}
function questionOf({ id, value }: { id?: string; value?: unknown }): ChatQuestion[] {
  const {
    type,
    tool,
    arguments: args,
    requests,
  } = (value ?? {}) as {
    type?: string;
    tool?: string;
    arguments?: ToolArguments;
    requests?: Record<string, { message: string }>;
  };
  const [first] = type === 'mcp_elicitation' ? Object.entries(requests ?? {}) : [];
  const deletes = tool === 'delete_for_good' || (tool === 'move_to_trash' && !args?.restore);
  return id && first
    ? [{ id, key: first[0], words: first[1].message, action: actionOf(tool, args), deletes }]
    : [];
}
/** What the button for yes says. "Continue" where the call doesn't tell, as for one file: that is shared or shown. */
export function actionOf(tool: string | undefined, args: ToolArguments | undefined): string {
  if (tool === 'delete_for_good') return 'Delete';
  if (tool === 'move_files') return 'Move';
  if (tool === 'move_to_trash' && args) return args.restore ? 'Restore' : 'Move to trash';
  if (tool === 'set_sharing' && args?.book_ids && args.shared !== undefined)
    return args.shared ? 'Share' : 'Stop sharing';
  if (tool === 'ask_about_cost' && args?.work)
    return args.work === 'narrate' ? 'Narrate' : 'Transcribe';
  return 'Continue';
}
/** LangSmith has no access to the library for this person. */
const cantOpen = ({ value }: { value?: unknown }) =>
  (value as { type?: string } | undefined)?.type === 'credential_authorization_required';

/** What `res.json()` gives */
const answered = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

async function fetchChat(using: typeof fetch, url: string, init?: RequestInit) {
  // (LangGraph's client asks which version it talks to, and does without an answer.)
  if (url.endsWith('/agent/info')) return new Response(null, { status: 404 });
  // Whether an answer that broke off is still being written. Carrel only has a list of those.
  const [, runs, run] = /^(.*\/runs)\/([^/?]+)$/.exec(url) ?? [];
  const asks = run && run !== 'stream';
  const res = await using(asks ? `${runs}?status=running` : url, init);
  // Not Carrel, but something before it: Carrel is starting, say. As good as no connection.
  if (!res.headers.has(API_LEVEL_HEADER)) throw new TypeError('Failed to fetch');
  if (!asks || !res.ok) return res;
  const running = (await res.json()) as ChatRun[];
  return answered(running.find((r) => r.run_id === run) ?? { status: 'success' });
}

export function useChat({
  baseUrl,
  fetch: using,
  id,
  onId,
  stopChat,
  say,
  whenBack,
}: {
  /** Carrel's address */
  baseUrl: string;
  /** Asks as whoever is signed in */
  fetch: typeof fetch;
  /** None yet: a new chat */
  id: string | null;
  onId: (id: string) => void;
  /** Never fails: it says itself what went wrong. */
  stopChat: (id: string, text: string) => Promise<unknown>;
  /** Shows a short note */
  say: (words: string) => void;
  /**
   * Tells when there may be a connection again, until what it returns is called. Then it goes on by itself. `sent`: the
   * server had their message, so that it isn't sent again.
   */
  whenBack: (back: () => void, sent: boolean) => (() => void) | undefined;
}) {
  const [waits, setWaits] = useState(false);
  /** How far a narration or transcript is, from Carrel, and in which step of the agent */
  const [audio, setAudio] = useState<Partial<Audio> & { step?: string | undefined }>();
  /** The words when Stop was pressed. LangSmith forgets those of a cut answer, so Carrel puts them back. */
  const read = useRef('');
  const stopping = useRef<Promise<unknown>>(Promise.resolve());
  const sent = useRef(true);
  /** They tapped Try again after the agent had stopped: the message may go out once more, also by itself. */
  const wanted = useRef(false);
  /** Why the chat couldn't be loaded. LangGraph's client doesn't say. */
  const notLoaded = useRef<unknown>(undefined);

  const chat = useStream<{ messages: BaseMessage[] }>({
    apiUrl: `${baseUrl}/api/v1/agent`,
    assistantId: 'carrel',
    threadId: id,
    onThreadId: onId,
    onCreated: () => void (sent.current = true),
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
        if (!(url as string).endsWith('/state')) return fetchChat(using, url as string, init);
        const res = await fetchChat(using, url as string, init).catch((e) => {
          notLoaded.current = e;
          throw e;
        });
        // (One that isn't there yet has nothing to load.)
        const { ok, status } = res;
        notLoaded.current = !ok && status !== 404 && { status, text: await res.clone().text() };
        return res;
      }
      stopping.current = stopChat(stop[1]!, read.current);
      await stopping.current;
      return answered({});
    },
  });
  const now = useRef(chat);
  now.current = chat;
  const { messages, isLoading } = chat;
  const step = messages.findLast((m) => m.getType() === 'ai');
  useChannelEffect(chat, ['custom'], {
    onEvent: ({ method, params }) => {
      if (method !== 'custom') return;
      setAudio({ ...(params.data.payload as { audio?: Audio }).audio, step: step?.id });
    },
  });
  const last = messages.at(-1);
  /** What went wrong before the chat was loaded again, and with that. */
  const [over, setOver] = useState<{ before: unknown; now: unknown }>();
  const loading = useRef(false);
  const load = async (before: unknown) => {
    notLoaded.current = undefined;
    loading.current = true;
    await chat.hydrate().finally(() => (loading.current = false));
    setOver({ before, now: notLoaded.current });
  };
  const wrong = over && chat.error === over.before ? over.now : chat.error;
  const problem = isLoading ? undefined : problemOf(wrong);

  const open = isLoading || problem ? [] : chat.interrupts;
  /** The last thing they sent is a Yes or No */
  const replied = useRef(false);
  const reply = (q: ChatQuestion, action: 'accept' | 'decline') => {
    replied.current = true;
    setOver(undefined);
    const responses = { [q.key]: { action } };
    chat
      .respond({ responses }, { interruptId: q.id })
      // (Then the question shows again, if it's still open. If that can't be loaded either, that is said.)
      .catch(async (e: unknown) => {
        await load(e);
        if (!notLoaded.current) say(problemOf(e)!.text);
      });
  };

  const send = (content: string) => {
    replied.current = false;
    sent.current = false;
    setOver(undefined);
    void chat.submit({ messages: [{ type: 'human', content }] as never });
  };
  const stop = () => {
    read.current = isAnswer(last) ? last.text : '';
    void chat.stop();
  };
  /**
   * What the server has comes first: the message may have arrived, and its answer too. By itself (`tapped` is false)
   * it never sends a message again that the server had: with Full access the agent could do the same work twice. Once
   * Carrel has asked something, the message isn't sent again at all: the agent would start anew, and could do what
   * they said no to.
   */
  const again = async (tapped: boolean) => {
    if (loading.current) return;
    if (tapped && problem?.ended) wanted.current = true;
    const asked = messages.findLast(isPerson);
    await load(chat.error);
    if (notLoaded.current) return;
    const maySend = tapped || wanted.current;
    wanted.current = false;
    const { messages: there, isLoading: goesOn, interrupts, error } = now.current;
    const at = there.findIndex((m) => m.id === asked?.id);
    const since = at < 0 ? [] : there.slice(at);
    // (That is how Carrel keeps a No in the chat: own-agent.ts.)
    const refused = since.some((m) => m.id?.startsWith('no-'));
    if (!asked || goesOn || interrupts.length || replied.current || refused) return;
    if (isAnswer(since.at(-1))) return;
    if (!maySend && (sent.current || since.length)) return setOver({ before: error, now: FAILED });
    sent.current = false;
    setOver(undefined);
    await now.current.submit({
      messages: [{ type: 'human', id: asked.id, content: asked.text }] as never,
    });
  };
  const goOn = useRef({ again, whenBack });
  goOn.current = { again, whenBack };
  useEffect(() => {
    if (problem?.lost)
      return goOn.current.whenBack(
        () => void goOn.current.again(false),
        sent.current && !wanted.current,
      );
  }, [problem?.lost]);

  return {
    messages,
    /** It is still being fetched. */
    isLoading: chat.isThreadLoading,
    /** An answer is being written. */
    isAnswering: isLoading,
    /** What it does while there is nothing to read yet */
    doing: !isLoading
      ? ''
      : waits
        ? 'Waiting for connection…'
        : isAnswer(last)
          ? ''
          : isPerson(last)
            ? 'Thinking…'
            : !withFiles(step)
              ? 'Working…'
              : audio?.work && audio.step === step?.id
                ? `${audio.work === 'narrate' ? 'Narrating' : 'Transcribing'}… ${audio.percent}%`
                : 'Working with files…',
    problem:
      problem?.text ??
      (open.some(cantOpen)
        ? 'Ask Carrel can’t open your library. Turn it off and on again in Settings.'
        : undefined),
    /** Trying again can help. */
    canTryAgain: !!problem,
    // (One at a time: a No ends the others too, and the agent calls again what is still wanted.)
    question: open.flatMap(questionOf)[0],
    send,
    stop,
    reply,
    again: () => again(true),
  };
}

/** Where a link in an answer goes: to a page of Carrel's own, or elsewhere (`host` is shown). Else it is no link. */
export function answerLink(href: string): { path: string } | { host: string } | undefined {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    // (A model can write one that isn't an address, such as https://[.)
    return;
  }
  // (By its path: a server can have another address than the one that is used here.)
  return /^\/(read|listen|books|study\/decks)\/[0-9a-f-]{36}(\/|$)/.test(url.pathname)
    ? { path: url.pathname + url.search }
    : { host: url.host || url.pathname };
}
