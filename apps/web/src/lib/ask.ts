import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, qk } from './api';
import { useRunsServer } from './me';
import { useMedia } from './use-media';

/** The chat that is open. A tab keeps it, so that a reload shows it again. */
interface Asking {
  /** In the panel. (On a narrow window the chat is a page, /ask.) */
  open: boolean;
  /** None yet: a new one */
  chat: string | null;
  /** What a new message starts with */
  text: string;
  /** Another number for each chat that is opened */
  n: number;
}

const KEY = 'carrel.ask';
const NONE: Asking = { open: false, chat: null, text: '', n: 0 };
const listeners = new Set<() => void>();
let asking = NONE;
try {
  asking = { ...NONE, ...JSON.parse(sessionStorage.getItem(KEY) ?? '{}') };
} catch {
  /* a new one */
}

export function setAsking(change: Partial<Asking>) {
  asking = { ...asking, ...change };
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ open: asking.open, chat: asking.chat }));
  } catch {
    /* only until the page is loaded again */
  }
  for (const f of listeners) f();
}

/** Opens a chat, or a new one that starts with `text`. */
export const showChat = (chat: string | null, text = '') =>
  setAsking({ chat, text, n: asking.n + 1 });

export const useAsking = () =>
  useSyncExternalStore(
    (changed) => {
      listeners.add(changed);
      return () => listeners.delete(changed);
    },
    () => asking,
  );

/** Whether this server has the agent, and whether it is on. Only for whoever runs the server. */
export const useOwnAgent = () =>
  useQuery({
    queryKey: qk.ownAgent,
    queryFn: api.ownAgent,
    enabled: useRunsServer() === true,
    staleTime: 5 * 60_000,
  }).data;

/** There is room for the panel beside the page. */
export const useAskBeside = () => useMedia('(min-width: 1280px)');
