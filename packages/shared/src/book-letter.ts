import type { BookSort } from './schemas.js';

/** File a book under its sortable title or the first author's last name. */
export function bookListLetter(sort: BookSort, sortTitle: string, author?: string | null): string {
  const by = sort === 'author' ? author?.trim().split(/\s+/).pop() : sortTitle;
  const c = (by ?? '')
    .normalize('NFD')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .charAt(0)
    .toUpperCase();
  return /[A-Z]/.test(c) ? c : '#';
}
