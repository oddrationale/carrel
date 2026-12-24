import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { effectWords } from '@carrel/shared';
import { api, errorMessage } from '../lib/api';
import { Dialog } from './Dialog';
import { Spinner } from './ui';

export const removalPreview = (editionId: string | undefined) => ({
  queryKey: ['preview', 'deleteEdition', editionId],
  queryFn: () => api.previewChange({ operation: 'deleteEdition', input: { id: editionId! } }),
  enabled: !!editionId,
  retry: false,
  // Ask again each time: it says how things are now.
  gcTime: 0,
});

/**
 * Asks before a file is deleted for good. What goes with it, and who else loses it, is the server's to say
 * (`POST /preview`), in the same words that agents get.
 */
export function RemoveEditionDialog({
  editionId,
  title,
  keep,
  remove,
  children,
  unavailable,
  busy,
  onRemove,
  onClose,
}: {
  editionId: string | undefined;
  title: string;
  keep: string;
  remove: string;
  /** Said under what is lost */
  children?: ReactNode;
  /** Why there is nothing to remove, in place of the question */
  unavailable?: string | undefined;
  busy: boolean;
  onRemove: (mark: string) => void;
  onClose: () => void;
}) {
  const preview = useQuery(removalPreview(unavailable ? undefined : editionId));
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
            {unavailable ? 'Close' : keep}
          </button>
          {!unavailable && (
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={() => preview.data && onRemove(preview.data.mark)}
              disabled={!preview.data || preview.isFetching || busy}
            >
              {remove}
            </button>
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
        </div>
      ) : preview.isError ? (
        <p className="text-body" role="alert">
          {errorMessage(preview.error)}
        </p>
      ) : (
        <p className="flex items-center gap-2 text-caption text-text-muted" role="status">
          <Spinner className="!h-4 !w-4" label="" /> Checking what this removes…
        </p>
      )}
    </Dialog>
  );
}
