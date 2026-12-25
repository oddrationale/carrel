import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { effectWords } from '@carrel/shared';
import { api, ApiError, errorMessage } from '../lib/api';
import { AgreeButton } from './AgreeButton';
import { Dialog } from './Dialog';
import { Spinner } from './ui';

export const removalPreview = (
  editionId: string | undefined,
  operation: 'deleteEdition' | 'deleteReplacedAudio' = 'deleteEdition',
) => ({
  queryKey: ['preview', operation, editionId],
  queryFn: () => api.previewChange({ operation, input: { id: editionId! } }),
  enabled: !!editionId,
  retry: false,
  // Ask again each time: it says how things are now.
  gcTime: 0,
});

/** Why a removal didn't happen, for the person: the server's own words for `changed` are for agents. */
export const removalError = (error: unknown) =>
  error instanceof ApiError && error.code === 'changed'
    ? 'This changed while it was open. Nothing was deleted. Check it again.'
    : errorMessage(error);

/**
 * Asks before a file is deleted for good, or only its older audio. What goes with it, and who else loses it, is the
 * server's to say (`POST /preview`), in the same words that agents get.
 */
export function RemoveEditionDialog({
  editionId,
  olderAudio,
  title,
  children,
  unavailable,
  problem,
  busy,
  onRemove,
  onClose,
  onStopSharing,
}: {
  editionId: string | undefined;
  /** Only the audio that newer audio replaced goes. */
  olderAudio?: boolean;
  title: string;
  /** Said under what is lost */
  children?: ReactNode;
  /** Why there is nothing to remove, in place of the question */
  unavailable?: string | undefined;
  /** Why the last try didn't remove anything. Said here: a snackbar isn't drawn over a dialog. */
  problem?: string | undefined;
  busy: boolean;
  onRemove: (mark: string) => void;
  onClose: () => void;
  /** Offered when the file is the only one others can open in a shared book, which stays while it is shared */
  onStopSharing?: () => void;
}) {
  const preview = useQuery(
    removalPreview(
      unavailable ? undefined : editionId,
      olderAudio ? 'deleteReplacedAudio' : 'deleteEdition',
    ),
  );
  const words = preview.data && effectWords(preview.data.effects);
  return (
    <Dialog
      open={!!editionId}
      onClose={onClose}
      title={title}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus>
            {unavailable ? 'Close' : 'Cancel'}
          </button>
          {onStopSharing &&
          preview.error instanceof ApiError &&
          preview.error.code === 'last_shared' ? (
            <button type="button" className="btn" onClick={onStopSharing}>
              Stop sharing the book…
            </button>
          ) : unavailable ? null : (
            <AgreeButton
              className="btn btn-danger-outline"
              to={[preview.data]}
              onAgree={() => preview.data && onRemove(preview.data.mark)}
              disabled={!preview.data || preview.isFetching || busy}
            >
              Delete
            </AgreeButton>
          )}
        </>
      }
    >
      {unavailable ? (
        <p className="text-body">{unavailable}</p>
      ) : words ? (
        <div className="flex flex-col gap-3">
          {words.paragraphs.map((paragraph) => (
            <p key={paragraph} className="text-body">
              {paragraph}
            </p>
          ))}
          {children}
          {problem && (
            <p className="text-body text-warning" role="alert">
              {problem}
            </p>
          )}
        </div>
      ) : preview.isError ? (
        <p className="text-body" role="alert">
          {errorMessage(preview.error)}
        </p>
      ) : (
        <p className="flex items-center gap-2 text-caption text-text-muted" role="status">
          <Spinner className="!h-4 !w-4" label="" /> Loading…
        </p>
      )}
    </Dialog>
  );
}
