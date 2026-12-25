import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { createWhoSees, type OneShared, type WhoSeesOptions } from '@carrel/client';
import { EDITION_SHARING, effectWords, type BookDetail, type EditionSharing } from '@carrel/shared';
import { Eye, EyeOff, Users } from 'lucide-react';
import { api } from '../lib/api';
import { howSure } from '../lib/how-sure';
import { AgreeButton } from './AgreeButton';
import { Dialog } from './Dialog';
import { useSnack } from './Snackbar';
import { Spinner } from './ui';

export const SHARING_ICON = { share: Users, keep: Users, hide: EyeOff, show: Eye } as const;

/**
 * Changes who sees one file of a book, or one summary or notes (`createWhoSees`). `dialog` asks before others get to
 * see it: the server says who will see what, and what is done carries that answer's mark.
 */
export function useWhoSees(
  book: BookDetail | undefined,
  /** It is the only file others can open in the book, and `note` says what can be done instead. */
  onLastShared?: (note: string) => void,
): { change: (one: OneShared, what: EditionSharing) => void; dialog: ReactNode } {
  const say = useSnack();
  const qc = useQueryClient();
  const latest = useRef<WhoSeesOptions>(null!);
  latest.current = {
    client: api,
    change: howSure.change,
    say,
    onLastShared: onLastShared ?? say,
    onSettled: () => void qc.invalidateQueries({ queryKey: ['library'] }),
  };
  const [who] = useState(() => createWhoSees(() => latest.current));
  const asked = useSyncExternalStore(who.subscribe, () => who.asked);
  const words = asked?.answer && effectWords(asked.answer.effects);
  const label = asked && EDITION_SHARING[asked.what].label;
  const dialog = asked && (
    <Dialog
      open
      onClose={who.close}
      title={words?.title ?? `${label}?`}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={who.close} data-autofocus>
            Cancel
          </button>
          <AgreeButton
            className="btn btn-primary"
            to={[asked.answer]}
            onAgree={() => void who.yes()}
            disabled={!asked.answer || asked.busy}
          >
            {words?.yes ?? label}
          </AgreeButton>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-body">
        {asked.problem && (
          <p className="text-warning" role="alert">
            {asked.problem}
          </p>
        )}
        {words
          ? words.paragraphs.map((p) => <p key={p}>{p}</p>)
          : !asked.problem && (
              <p className="flex items-center gap-2 text-caption text-text-muted" role="status">
                <Spinner className="!h-4 !w-4" label="" /> Loading…
              </p>
            )}
      </div>
    </Dialog>
  );
  return { change: (one, what) => void (book && who.change(book, one, what)), dialog };
}
