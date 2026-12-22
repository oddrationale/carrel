import type { Chat, ChatDetail, ChatMessage } from '@carrel/shared';
import { describe, expect, it, vi } from 'vite-plus/test';

import {
  chatToResume,
  ChatSession,
  groupChats,
  hideOpenLink,
  quotesIn,
  readOnFrom,
  shortTitle,
} from '../src/index.js';
import type { ChatApi } from '../src/chat.js';

const now = '2026-12-21T12:00:00.000Z';
const you = (id: string, text: string): ChatMessage => ({
  id,
  role: 'user',
  text,
  steps: [],
  status: 'done',
  createdAt: now,
});
const reply = (id: string, text: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: 'librarian',
  text,
  steps: [],
  status: 'done',
  createdAt: now,
  ...more,
});
const detail = (messages: ChatMessage[], running = false): ChatDetail => ({
  id: 'c1',
  title: 'Hello',
  running,
  createdAt: now,
  lastActivityAt: now,
  messages,
});

/** A stream the test writes to, as the server would. */
function stream() {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
  const raw = (s: string) => out.enqueue(new TextEncoder().encode(s));
  return {
    res: new Response(body),
    raw,
    send: (event: string, data: unknown) =>
      raw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
    values: (messages: ChatMessage[]) =>
      raw(
        `event: values\ndata: ${JSON.stringify({
          messages: messages.map(({ id, role, text, ...carrel }) => ({
            type: role === 'user' ? 'human' : 'ai',
            id,
            content: text,
            additional_kwargs: { carrel },
          })),
        })}\n\n`,
      ),
    end: () => out.close(),
    cut: () => out.error(new Error('connection lost')),
  };
}

function api(over: Partial<ChatApi> = {}): ChatApi {
  const no = () => Promise.reject(new Error('not expected'));
  return { chat: no, createChat: no, runChat: no, followChat: no, stopChat: no, ...over };
}

const text = (s: ChatSession) => s.getState().messages.map((m) => m.text);

describe('a chat', () => {
  it('is made with the first message, and shows the reply as it arrives', async () => {
    const s = stream();
    const createChat = vi.fn(async () => detail([]));
    const changed = vi.fn();
    const chat = new ChatSession(
      api({ createChat, runChat: async () => s.res }),
      { book: { id: 'b1', title: 'Emma' } },
      changed,
    );
    await chat.send('  Who is Emma?  ');
    expect(createChat).toHaveBeenCalledWith('b1');
    expect(chat.getState()).toMatchObject({ id: 'c1', phase: 'running', title: 'Who is Emma?' });
    expect(text(chat)).toEqual(['Who is Emma?', '']);

    s.values([you('m1', 'Who is Emma?'), reply('m2', '', { status: 'running' })]);
    s.send('custom', {
      type: 'steps',
      messageId: 'm2',
      steps: [{ id: 's', tool: 'read', label: 'Read Chapter 1', status: 'running' }],
    });
    // Pieces can be cut anywhere by the network.
    s.raw('event: messages\ndata: [{"type":"AIMessageChunk","id":"m2",');
    s.raw('"content":"Hand"},{}]\n\n: ping\n\n');
    s.send('messages', [{ type: 'AIMessageChunk', id: 'm2', content: 'some' }, {}]);
    await vi.waitFor(() => expect(text(chat)[1]).toBe('Handsome'));
    expect(chat.getState().messages[1]!.steps[0]!.label).toBe('Read Chapter 1');

    s.values([you('m1', 'Who is Emma?'), reply('m2', 'Handsome, clever, and rich.')]);
    s.end();
    await vi.waitFor(() => expect(chat.getState().phase).toBe('ready'));
    expect(text(chat)[1]).toBe('Handsome, clever, and rich.');
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('gives the words back when a message was not sent', async () => {
    const chat = new ChatSession(
      api({
        chat: async () => detail([you('m1', 'Hi'), reply('m2', 'Hello')]),
        runChat: () => Promise.reject(new Error('busy')),
      }),
      { chatId: 'c1' },
    );
    await chat.open();
    await expect(chat.send('And then?')).rejects.toThrow('busy');
    expect(chat.getState().phase).toBe('ready');
    expect(text(chat)).toEqual(['Hi', 'Hello']);
  });

  it('picks the reply up again when the connection drops', async () => {
    const first = stream();
    const second = stream();
    const running = [you('m1', 'Hi'), reply('m2', 'He', { status: 'running' })];
    const followChat = vi.fn(async () => second.res);
    const chat = new ChatSession(
      api({ runChat: async () => first.res, chat: async () => detail(running, true), followChat }),
      { chatId: 'c1' },
    );
    await chat.send('Hi');
    first.values(running);
    await vi.waitFor(() => expect(text(chat)).toEqual(['Hi', 'He']));
    first.cut();
    await vi.waitFor(() => expect(followChat).toHaveBeenCalled());
    second.values([you('m1', 'Hi'), reply('m2', 'Hello')]);
    second.end();
    await vi.waitFor(() => expect(chat.getState().phase).toBe('ready'));
    expect(text(chat)).toEqual(['Hi', 'Hello']);
  });

  it('says so when the chat is gone', async () => {
    const chat = new ChatSession(
      api({ chat: () => Promise.reject(Object.assign(new Error('gone'), { status: 404 })) }),
      { chatId: 'c1' },
    );
    await chat.open();
    expect(chat.getState()).toMatchObject({ phase: 'failed', offline: false });
  });

  it('answers the card, and shows it again when the answer did not arrive', async () => {
    const approval = { id: 'a1', actions: [{ tool: 't', title: 'Rename', details: [] }] };
    const runChat = vi.fn(() => Promise.reject(new Error('offline')));
    const chat = new ChatSession(
      api({
        chat: async () => ({ ...detail([you('m1', 'Rename it'), reply('m2', '')]), approval }),
        runChat,
      }),
      { chatId: 'c1' },
    );
    await chat.open();
    expect(chat.getState().approval).toEqual(approval);
    await expect(chat.answer([true])).rejects.toThrow('offline');
    expect(runChat).toHaveBeenCalledWith(
      'c1',
      { approval: { id: 'a1', approve: [true] } },
      expect.anything(),
    );
    expect(chat.getState().approval).toEqual(approval);
  });
});

describe('what both apps show', () => {
  const at = (iso: string, book?: string): Chat => ({
    id: iso,
    title: 'A chat',
    running: false,
    createdAt: iso,
    lastActivityAt: iso,
    ...(book ? { book: { id: book, title: book } } : {}),
  });

  it('goes on with the last chat about the book, or a recent one about the library', () => {
    const time = Date.parse(now);
    const old = at('2026-12-01T12:00:00Z', 'b1');
    const recent = at('2026-12-21T09:00:00Z');
    expect(chatToResume([recent, old], 'b1', time)).toBe(old);
    expect(chatToResume([old, recent], undefined, time)).toBe(recent);
    expect(chatToResume([old, at('2026-12-20T09:00:00Z')], undefined, time)).toBeUndefined();
  });

  it('groups chats by when they were last used', () => {
    const local = new Date(2026, 11, 21, 12);
    const day = (n: number) => at(new Date(2026, 11, 21 - n, 9).toISOString());
    expect(
      groupChats([day(0), day(2), day(6), day(7)], local).map((g) => [g.title, g.items.length]),
    ).toEqual([
      ['Today', 1],
      ['This week', 2],
      ['Earlier', 1],
    ]);
  });

  it('hides a link until it is complete, and shortens titles', () => {
    expect(hideOpenLink('So it goes [Chapter 1](cite:1a2')).toBe('So it goes ');
    expect(hideOpenLink('So [Chapter 1](cite:x) and')).toBe('So [Chapter 1](cite:x) and');
    expect(shortTitle('Frankenstein; or, The Modern Prometheus')).toBe('Frankenstein');
  });

  it('finds the quoted words to underline', () => {
    expect(quotesIn('He says “Call me Ishmael.” and “a damp … November”')).toEqual([
      'Call me Ishmael',
      'November',
      'a damp',
    ]);
  });

  it('counts a visit as reading only after a few pages', () => {
    expect(readOnFrom(0.4, 0.404)).toBe(false);
    expect(readOnFrom(0.4, 0.42)).toBe(true);
  });
});
