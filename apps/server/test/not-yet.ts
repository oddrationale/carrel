/**
 * What someone should be able to do with a book that another person shared, and can't until the
 * files people add are theirs (issue #41). access.test.ts expects each of these to be refused, for that reason
 * only, and nothing to be written. The list must be empty when the issue is finished.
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
    what: 'adds a file of their own to a book someone shared',
    attempt: async (w) => {
      const files = [{ upload: await w.file() }];
      await w.call('POST', `/books/${w.shared}/editions`, { files });
    },
  },
];
