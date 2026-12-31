import { describe, expect, it } from 'vite-plus/test';
import { volumeButtonsTurn } from '../src/volume-buttons.js';

const reading = { on: true, book: true, sheet: false, audio: false };

describe('volumeButtonsTurn', () => {
  it('takes the buttons while a book is read', () => {
    expect(volumeButtonsTurn(reading)).toBe(true);
  });

  it.each([{ on: false }, { book: false }, { sheet: true }, { audio: true }])(
    'leaves them to the volume: %o',
    (change) => {
      expect(volumeButtonsTurn({ ...reading, ...change })).toBe(false);
    },
  );
});
