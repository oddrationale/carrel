import type { AnswerStore, UnsureAnswer } from '@carrel/client';

const KEY = 'carrel.unsureAnswer';

/** The answer to a card that may not have arrived, in case the page is closed or loaded again before that is sure. */
export const unsureAnswer: AnswerStore = {
  get() {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? 'null') as UnsureAnswer | null;
    } catch {
      return null;
    }
  },
  set(answer) {
    try {
      if (answer) localStorage.setItem(KEY, JSON.stringify(answer));
      else localStorage.removeItem(KEY);
    } catch {
      // Storage may be off. Then it lasts as long as the page.
    }
  },
};
