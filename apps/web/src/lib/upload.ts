/** Sending books from this browser: see `createBookSender`. */
import { useSyncExternalStore } from 'react';
import { createBookSender } from '@carrel/client';
import { api, qk, queryClient } from './api';
import { sendFile } from './send-file';

export const sender = createBookSender<File>({
  api: () => api,
  send: sendFile,
  changed: () => {
    void queryClient.invalidateQueries({ queryKey: ['library'] });
    void queryClient.invalidateQueries({ queryKey: qk.jobs });
    void queryClient.invalidateQueries({ queryKey: qk.needs });
  },
});
export const useSending = () => useSyncExternalStore(sender.subscribe, sender.list);

const warn = (e: BeforeUnloadEvent) => e.preventDefault();
sender.subscribe(() => {
  if (sender.busy()) window.addEventListener('beforeunload', warn);
  else window.removeEventListener('beforeunload', warn);
});
