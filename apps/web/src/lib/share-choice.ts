import { useState } from 'react';

const made = (from: (string | undefined)[], into: string | undefined) =>
  JSON.stringify([into, from.map(String).toSorted((a, b) => a.localeCompare(b))]);

/**
 * A "share it with everyone here" tick, kept with what it was made for: what goes, and into which book. It counts only
 * while those are the same, so a dialog that lives on while the page behind it changes, or while other books are
 * picked, can't send a yes that was meant for something else.
 */
export function useShareChoice() {
  const [madeFor, setMadeFor] = useState<string>();
  return {
    isFor: (from: (string | undefined)[], into: string | undefined) => madeFor === made(from, into),
    set: (on: boolean, from: (string | undefined)[], into: string | undefined) =>
      setMadeFor(on ? made(from, into) : undefined),
    clear: () => setMadeFor(undefined),
  };
}
