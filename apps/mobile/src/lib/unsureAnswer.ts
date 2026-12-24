import type { AnswerStore, UnsureAnswer } from '@carrel/client';

import { KEYS, storage } from './storage';

/** The answer to a card that may not have arrived, in case the app is closed before that is sure. */
export const unsureAnswer: AnswerStore = {
  get: () => storage.getJSON<UnsureAnswer>(KEYS.unsureAnswer).catch(() => null),
  // (Without storage it lasts as long as the screen.)
  set: (answer) =>
    (answer ? storage.setJSON(KEYS.unsureAnswer, answer) : storage.remove(KEYS.unsureAnswer)).catch(
      () => {},
    ),
};
