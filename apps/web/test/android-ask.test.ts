import { answerLink } from '@carrel/client/chat';
import { expect, test } from 'vite-plus/test';
import { answerPage } from '../../mobile/src/lib/answer-page';

const ID = '00000000-0000-4000-8000-000000000010';
const ITEM = '00000000-0000-4000-8000-000000000020';
const opens = (path: string) => {
  const link = answerLink(`https://carrel.test${path}`);
  return link && 'path' in link ? answerPage(link.path) : link;
};

test('a link to Carrel in an answer opens its page on the phone', () => {
  expect(opens(`/read/${ID}?href=c1.xhtml&q=It+was+a`)).toEqual({
    opens: 'reader',
    edition: ID,
    href: 'c1.xhtml',
    q: 'It was a',
  });
  expect(opens(`/listen/${ID}?at=61000`)).toEqual({ opens: 'player', edition: ID, at: 61_000 });
  expect(opens(`/books/${ID}`)).toEqual({
    opens: 'page',
    to: { pathname: '/book/[id]', params: { id: ID } },
  });
  expect(opens(`/books/${ID}/notes/${ITEM}`)).toEqual({
    opens: 'page',
    to: { pathname: '/notes/[id]', params: { id: ITEM } },
  });
  expect(opens(`/study/decks/${ID}`)).toEqual({
    opens: 'page',
    to: { pathname: '/deck/[id]', params: { id: ID } },
  });
});

test('any other link shows where it goes, or is no link', () => {
  expect(opens('/settings')).toEqual({ host: 'carrel.test' });
  expect(answerLink('https://away.test/x')).toEqual({ host: 'away.test' });
  expect(answerLink('mailto:a@b.test')).toEqual({ host: 'a@b.test' });
  expect(answerLink('https://[')).toBeUndefined();
});
