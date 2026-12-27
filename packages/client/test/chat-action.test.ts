import { expect, it } from 'vite-plus/test';
import { actionOf } from '../src/chat.ts';

it('the button for yes says what happens, or "Continue" when the call doesn’t tell', () => {
  const books = { book_ids: ['b1'] };
  expect(actionOf('set_sharing', { ...books, shared: true })).toBe('Share');
  expect(actionOf('set_sharing', { ...books, shared: false })).toBe('Stop sharing');
  // One file can be someone else's: then it is shown or hidden.
  expect(actionOf('set_sharing', { shared: false })).toBe('Continue');
  expect(actionOf('ask_about_cost', { work: 'narrate' })).toBe('Narrate');
  expect(actionOf('ask_about_cost', { work: 'transcribe' })).toBe('Transcribe');
  expect(actionOf('move_to_trash', books)).toBe('Move to trash');
  expect(actionOf('move_to_trash', { ...books, restore: true })).toBe('Restore');
  for (const tool of ['set_sharing', 'move_to_trash', 'add_book'])
    expect(actionOf(tool, undefined)).toBe('Continue');
});
