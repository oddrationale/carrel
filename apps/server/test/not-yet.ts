/**
 * What someone should be able to do with a book that another person shared, and can't until cards, notes and
 * added files say whose they are (issue #41). access.test.ts expects each of these to be refused, for that
 * reason only, and nothing to be written. The list must be empty when the issue is finished.
 */
interface World {
  /** The other person's requests; throws the answer when it isn't a success */
  call: (method: string, url: string, body?: unknown) => Promise<any>;
  /** A file they sent */
  file: () => Promise<string>;
  /** A book of the owner's that everyone sees */
  shared: string;
}

export const NOT_YET: { what: string; attempt: (w: World) => Promise<void> }[] = [
  {
    what: 'makes cards of their own from a book someone shared',
    attempt: async (w) => {
      await w.call('POST', '/cards', { bookId: w.shared, question: 'Q', answer: 'A' });
    },
  },
  {
    what: 'keeps notes of their own on a book someone shared',
    attempt: async (w) => {
      await w.call('POST', `/books/${w.shared}/derived`, {
        kind: 'summary',
        title: 'Mine',
        format: 'markdown',
        body: 'Mine',
        provenance: { madeBy: 'owner' },
      });
    },
  },
  {
    what: 'adds a file of their own to a book someone shared',
    attempt: async (w) => {
      const files = [{ upload: await w.file() }];
      await w.call('POST', `/books/${w.shared}/editions`, { files });
    },
  },
];
