import { useQuery } from '@tanstack/react-query';
import { showingOne, type OneShared } from '@carrel/client';
import { EDITION_SHARING, effectWords, type PreviewResponse } from '@carrel/shared';
import { api, errorMessage } from '../lib/api';
import { PREVIEW_QUERY, usePressOn } from '../lib/share-preview';
import { Dialog } from './Dialog';
import { Spinner } from './ui';

/**
 * Asks before others get to see a file, a summary or notes: one of one's own being shared, or one shown again. The
 * server says who will see what (`POST /preview`), and what is done carries that answer's mark.
 */
export function ShowFileDialog({
  one,
  what,
  problem,
  busy,
  onYes,
  onClose,
}: {
  one: OneShared;
  what: 'share' | 'show';
  /** Why the last try didn't do it. Said here: a snackbar isn't drawn over a dialog. */
  problem?: string | undefined;
  busy: boolean;
  onYes: (answer: PreviewResponse) => void;
  onClose: () => void;
}) {
  const request = showingOne(one, what);
  const preview = useQuery({
    queryKey: ['preview', request.operation, request.input],
    queryFn: () => api.previewChange(request),
    ...PREVIEW_QUERY,
  });
  const isPressOn = usePressOn(preview.data);
  const words = preview.data && effectWords(preview.data.effects);
  return (
    <Dialog
      open
      onClose={onClose}
      title={words?.title ?? `${EDITION_SHARING[what].label}?`}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose} data-autofocus>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => preview.data && isPressOn(preview.data) && onYes(preview.data)}
            disabled={!preview.data || preview.isFetching || busy}
          >
            {words?.yes ?? EDITION_SHARING[what].label}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-body">
        {problem && (
          <p className="text-warning" role="alert">
            {problem}
          </p>
        )}
        {words ? (
          words.paragraphs.map((p) => <p key={p}>{p}</p>)
        ) : preview.isError ? (
          <p role="alert">{errorMessage(preview.error)}</p>
        ) : (
          <p className="flex items-center gap-2 text-caption text-text-muted" role="status">
            <Spinner className="!h-4 !w-4" label="" /> Checking who will see it…
          </p>
        )}
      </div>
    </Dialog>
  );
}
