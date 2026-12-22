/**
 * One open chat with the librarian, for both apps: what to show, and sending, answering, stopping.
 * The server writes the reply whether or not anyone listens, so this only follows it: when the
 * connection drops or the app was asleep, it asks for the conversation again and goes on from there.
 */
import {
  chatTitleFrom,
  type ChatApproval,
  type ChatDetail,
  type ChatMessage,
  type ChatStreamEvent,
  type RunChatRequest,
  type StreamMessage,
} from '@carrel/shared';

export interface ChatState {
  /** null until the first message is sent */
  id: string | null;
  title: string;
  book?: { id: string; title: string };
  spoilerProtection?: boolean;
  messages: ChatMessage[];
  approval?: ChatApproval;
  phase: 'loading' | 'ready' | 'running' | 'failed';
  /** The server can't be reached; it keeps trying while a reply is being written. */
  offline: boolean;
}

/** The parts of the API client a chat needs. */
export interface ChatApi {
  chat(id: string): Promise<ChatDetail>;
  createChat(bookId?: string): Promise<ChatDetail>;
  runChat(id: string, body: RunChatRequest, signal?: AbortSignal): Promise<Response>;
  followChat(id: string, signal?: AbortSignal): Promise<Response>;
  stopChat(id: string): Promise<unknown>;
}

const RETRY_MS = [1000, 2000, 4000, 8000, 15_000];

const messageFrom = (m: StreamMessage): ChatMessage => ({
  id: m.id,
  role: m.type === 'human' ? 'user' : 'librarian',
  text: m.content,
  ...m.additional_kwargs.carrel,
});

/** Server-sent events from a response body, one at a time. */
export async function* readEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<ChatStreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      rest += decoder.decode(value, { stream: true });
      const blocks = rest.split(/\r?\n\r?\n/);
      rest = blocks.pop()!;
      for (const block of blocks) {
        let event = '';
        let data = '';
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (event && data) yield { event, data: JSON.parse(data) } as ChatStreamEvent;
      }
    }
  } finally {
    // Also ends the request when the reader stops early.
    void reader.cancel().catch(() => {});
  }
}

export class ChatSession {
  private state: ChatState;
  private listeners = new Set<() => void>();
  private following: AbortController | null = null;
  private closed = false;
  private temp = 0;

  constructor(
    private api: ChatApi,
    start: { chatId?: string; book?: { id: string; title: string }; spoilerProtection?: boolean },
    /** A new chat got its id, or a reply ended: lists elsewhere are out of date. */
    private onChange: (s: ChatState) => void = () => {},
  ) {
    this.state = {
      id: start.chatId ?? null,
      title: '',
      ...(start.book ? { book: start.book } : {}),
      ...(start.spoilerProtection !== undefined
        ? { spoilerProtection: start.spoilerProtection }
        : {}),
      messages: [],
      phase: start.chatId ? 'loading' : 'ready',
      offline: false,
    };
  }

  getState = (): ChatState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private set(patch: Partial<ChatState>) {
    if (this.closed) return;
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  /** Load the chat, or pick it up again after the app was in the background. */
  async open(): Promise<void> {
    this.closed = false;
    if (!this.state.id) return;
    await this.sync();
  }

  /** Stop listening. The reply goes on on the server. */
  close(): void {
    this.closed = true;
    this.following?.abort();
    this.following = null;
  }

  /** Send a message. Rejects when it wasn't sent, so the words stay in the box. */
  async send(text: string): Promise<void> {
    const message = text.trim();
    if (!message || this.state.phase === 'running') return;
    const before = this.state;
    const now = new Date().toISOString();
    const mark = `new-${++this.temp}`;
    this.set({
      title: before.title || chatTitleFrom(message),
      phase: 'running',
      approval: undefined,
      messages: [
        ...before.messages,
        {
          id: `${mark}-you`,
          role: 'user',
          text: message,
          steps: [],
          status: 'done',
          createdAt: now,
        },
        { id: mark, role: 'librarian', text: '', steps: [], status: 'running', createdAt: now },
      ],
    });
    try {
      let { id } = before;
      if (!id) {
        ({ id } = await this.api.createChat(before.book?.id));
        this.set({ id });
      }
      await this.start({ message });
    } catch (e) {
      const { id } = this.state;
      this.set({ ...before, approval: before.approval, id });
      throw e;
    }
  }

  /** Answer the card: yes or no for each change. */
  async answer(approve: boolean[]): Promise<void> {
    const { approval, messages } = this.state;
    if (!approval) return;
    const before = this.state;
    this.set({
      approval: undefined,
      phase: 'running',
      messages: messages.map((m, i) =>
        i === messages.length - 1 ? { ...m, status: 'running' } : m,
      ),
    });
    try {
      await this.start({ approval: { id: approval.id, approve } });
    } catch (e) {
      this.set({ ...before, approval });
      throw e;
    }
  }

  /** Ask for the last answer again. */
  async retry(): Promise<void> {
    const before = this.state;
    const last = before.messages.map((m) => m.role).lastIndexOf('user');
    if (last < 0 || before.phase === 'running') return;
    this.set({
      phase: 'running',
      approval: undefined,
      messages: [
        ...before.messages.slice(0, last + 1),
        {
          id: `new-${++this.temp}`,
          role: 'librarian',
          text: '',
          steps: [],
          status: 'running',
          createdAt: new Date().toISOString(),
        },
      ],
    });
    try {
      await this.start({ retry: true });
    } catch (e) {
      this.set({ ...before, approval: before.approval });
      throw e;
    }
  }

  async stop(): Promise<void> {
    if (this.state.id && this.state.phase === 'running') await this.api.stopChat(this.state.id);
  }

  /** Resolves once the server has taken the message; the reply comes in by itself. */
  private async start(body: RunChatRequest): Promise<void> {
    const signal = this.newFollow();
    const res = await this.api.runChat(this.state.id!, body, signal);
    this.onChange(this.state);
    void this.follow(res, signal);
  }

  private newFollow(): AbortSignal {
    this.following?.abort();
    this.following = new AbortController();
    return this.following.signal;
  }

  private async follow(res: Response, signal: AbortSignal): Promise<void> {
    try {
      if (res.body)
        for await (const e of readEvents(res.body)) {
          if (signal.aborted) return;
          this.apply(e);
        }
    } catch {
      /* the connection broke; ask again below */
    }
    if (signal.aborted || this.closed) return;
    if (this.state.messages.at(-1)?.status === 'running') await this.sync(signal);
    else this.settled();
  }

  private settled() {
    this.set({ phase: 'ready', offline: false });
    this.onChange(this.state);
  }

  private apply(e: ChatStreamEvent) {
    const { messages } = this.state;
    if (e.event === 'values') {
      const waiting = e.data.__interrupt__?.[0]?.value;
      this.set({ messages: e.data.messages.map(messageFrom), approval: waiting, offline: false });
    } else if (e.event === 'messages') {
      const [piece] = e.data;
      this.set({
        messages: messages.map((m) =>
          m.id === piece.id ? { ...m, text: m.text + piece.content } : m,
        ),
      });
    } else if (e.event === 'custom')
      this.set({
        messages: messages.map((m) =>
          m.id === e.data.messageId ? { ...m, steps: e.data.steps } : m,
        ),
      });
  }

  /** Ask the server how things stand, and follow the reply if one is being written. */
  private async sync(signal = this.newFollow()): Promise<void> {
    for (let tries = 0; !signal.aborted && !this.closed; tries++) {
      try {
        const c = await this.api.chat(this.state.id!);
        if (signal.aborted) return;
        this.set({
          title: c.title,
          book: c.book,
          spoilerProtection: c.spoilerProtection,
          messages: c.messages,
          approval: c.approval,
          offline: false,
        });
        if (!c.running) return this.settled();
        this.set({ phase: 'running' });
        const res = await this.api.followChat(c.id, signal);
        return await this.follow(res, signal);
      } catch (e) {
        if (signal.aborted) return;
        const status = (e as { status?: number }).status ?? 0;
        // Gone, or not ours: trying again won't help.
        if (status >= 400 && status < 500) return this.set({ phase: 'failed' });
        if (this.state.phase === 'loading' && tries >= 2)
          return this.set({ phase: 'failed', offline: true });
        this.set({ offline: true });
        await new Promise((r) => setTimeout(r, RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]));
      }
    }
  }
}
