import { useQuery } from '@tanstack/react-query';
import {
  EDITION_SHARING,
  effectWords,
  type PreviewRequest,
  type PreviewResponse,
} from '@carrel/shared';
import { api, errorMessage } from '../lib/api';
import { PREVIEW_QUERY } from '../lib/share-preview';
import { Dialog } from './Dialog';
import { Spinner } from './ui';

/** The change that lets others see a file, as `POST /preview` takes it. */
export const showingFile = (editionId: string, what: 'share' | 'show'): PreviewRequest =>
  what === 'share'
    ? { operation: 'setEditionSharing', input: { id: editionId, shared: true } }
    : { operation: 'setEditionHidden', input: { id: editionId, hidden: false } };

/**
 * Asks before others get to see a file: one shared on someone else's book, or one shown again. The server says who
 * will see what (`POST /preview`), and what is done carries that answer's mark.
 */
export function ShowFileDialog({
  editionId,
  what,
  problem,
  busy,
  onYes,
  onClose,
}: {
  editionId: string;
  what: 'share' | 'show';
  /** Why the last try didn't do it. Said here: a snackbar isn't drawn over a dialog. */
  problem?: string | undefined;
  busy: boolean;
  onYes: (answer: PreviewResponse) => void;
  onClose: () => void;
}) {
  const preview = useQuery({
    queryKey: ['preview', what, editionId],
    queryFn: () => api.previewChange(showingFile(editionId, what)),
    ...PREVIEW_QUERY,
  });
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
            onClick={() => preview.data && onYes(preview.data)}
            disabled={!preview.data || preview.isFetching || busy}
          >
            {EDITION_SHARING[what].label}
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
