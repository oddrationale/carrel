import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useLocation } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { askedWords, createWhoSees } from '@carrel/client';
import { EDITION_SHARING } from '@carrel/shared';
import { Eye, EyeOff, Users } from 'lucide-react';
import { api } from '../lib/api';
import { howSure } from '../lib/how-sure';
import { AgreeButton } from './AgreeButton';
import { Dialog } from './Dialog';
import { useSnack } from './Snackbar';
import { Spinner } from './ui';

export const SHARING_ICON = { share: Users, keep: Users, hide: EyeOff, show: Eye } as const;

type Change = ReturnType<typeof createWhoSees>['change'];
const Ctx = createContext<Change>(async () => {});
/** Changes who sees files of a book, or one summary or notes (`createWhoSees`). It asks before others get to see them. */
export const useWhoSees = () => useContext(Ctx);

/** Asks on any page: the server says who will see what, and what is done carries that answer's mark. */
export function WhoSeesProvider({ children }: { children: ReactNode }) {
  const say = useSnack();
  const qc = useQueryClient();
  const [who] = useState(() =>
    createWhoSees(() => ({
      client: api,
      change: howSure.change,
      say,
      onSettled: () => void qc.invalidateQueries({ queryKey: ['library'] }),
    })),
  );
  // (A question about one book doesn't follow to another page.)
  const path = useLocation({ select: (l) => l.pathname });
  useEffect(() => who.leave, [who, path]);
  const asked = useSyncExternalStore(who.subscribe, () => who.asked);
  const words = asked && askedWords(asked);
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
            to={[asked.answers]}
            onAgree={() => void who.yes()}
            disabled={!words || asked.busy}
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
          ? words.paragraphs.map((p) => (
              <p key={p} className="whitespace-pre-line">
                {p}
              </p>
            ))
          : !asked.problem && (
              <p className="flex items-center gap-2 text-caption text-text-muted" role="status">
                <Spinner className="!h-4 !w-4" label="" /> Loading…
              </p>
            )}
      </div>
    </Dialog>
  );
  return (
    <Ctx.Provider value={who.change}>
      {children}
      {dialog}
    </Ctx.Provider>
  );
}
