import { useEffect, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage, qk } from '../lib/api';
import { audio, useAudio } from '../audio/engine';
import { Dialog } from './Dialog';
import { Spinner } from './ui';
import { clock } from '../lib/format';

/** The audiobook's transcript; the line being read is marked and kept in view. Tap a line to play from it. */
export function TranscriptDialog({
  editionId,
  open,
  onClose,
}: {
  editionId: string;
  open: boolean;
  onClose: () => void;
}) {
  const a = useAudio();
  const q = useQuery({
    queryKey: qk.transcript(editionId),
    queryFn: () => api.transcript(editionId),
    enabled: open,
    staleTime: 5 * 60_000,
  });
  const segments = useMemo(() => q.data?.segments ?? [], [q.data]);
  const here = a.editionId === editionId ? a.positionMs : -1;
  let current = -1;
  for (let i = 0; i < segments.length && segments[i]!.startMs <= here; i++) current = i;
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!open || current < 0) return;
    list.current
      ?.querySelector(`[data-line="${current}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [open, current]);

  return (
    <Dialog open={open} onClose={onClose} title="Transcript" closeButton width={640}>
      {q.isPending ? (
        <div className="flex justify-center py-8 text-text-muted">
          <Spinner label="Loading the transcript" />
        </div>
      ) : q.isError ? (
        <p className="text-caption text-danger">{errorMessage(q.error)}</p>
      ) : (
        <ol ref={list} className="-mx-6 max-h-[65vh] overflow-y-auto" data-testid="transcript">
          {segments.map((s, i) => (
            <li key={i} data-line={i}>
              <button
                type="button"
                className={`flex w-full gap-4 px-6 py-2 text-left hover:bg-surface-2 ${i === current ? 'bg-spoken' : ''}`}
                aria-current={i === current ? 'true' : undefined}
                onClick={() => audio.seek(s.startMs)}
              >
                <span className="w-14 flex-none pt-0.5 text-time text-text-muted tabular">
                  {clock(s.startMs)}
                </span>
                <span className={`min-w-0 flex-1 text-body ${i === current ? 'font-medium' : ''}`}>
                  {s.speaker && <span className="text-text-muted">{s.speaker}: </span>}
                  {s.text}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}
