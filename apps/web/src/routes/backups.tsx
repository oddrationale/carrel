import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, CloudOff, CloudUpload, Download, TriangleAlert } from 'lucide-react';
import type { Backup, BackupsResponse } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { useSnack } from '../components/Snackbar';
import { PageLoading, Spinner } from '../components/ui';
import { ago, bytes } from '../lib/format';

const KIND: Record<Backup['kind'], string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  manual: 'Made by you',
};

/** One line for Settings: "Backed up 3 hours ago · copied off the server". */
export function backupLine(data: BackupsResponse | undefined): string {
  if (!data) return ' ';
  const last = data.items.find((b) => b.status === 'done');
  const failed = data.items[0]?.status === 'failed';
  if (!last) return failed ? 'The last backup didn’t finish' : 'Not backed up yet';
  const when = `Backed up ${ago(last.finishedAt ?? last.createdAt)}`;
  if (failed) return `${when} · the last backup didn’t finish`;
  return data.offsite
    ? `${when}${last.uploaded ? ' · copied off the server' : ' · not copied off the server'}`
    : when;
}

/** "Every day at 3:00" for the common cron shapes; otherwise the cron itself. */
export function scheduleLabel(cron: string | null): string {
  if (!cron) return 'Automatic backups are off.';
  const m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(cron.trim());
  if (m) return `A backup is made every day at ${m[2]}:${m[1]!.padStart(2, '0')}.`;
  return `Backups run on the schedule “${cron}”.`;
}

export function BackupsPage() {
  const qc = useQueryClient();
  const say = useSnack();
  const backups = useQuery({
    queryKey: qk.backups,
    queryFn: api.backups,
    refetchInterval: (q) =>
      q.state.data?.items.some((b) => b.status === 'queued' || b.status === 'running')
        ? 3000
        : false,
  });
  const now = useMutation({
    mutationFn: () => api.backUpNow(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.backups });
      say('Backing up. This takes a minute or two.');
    },
    onError: (e) => say(errorMessage(e)),
  });

  if (backups.isPending) return <PageLoading />;
  const data = backups.data;
  const items = data?.items ?? [];
  const busy = items.some((b) => b.status === 'queued' || b.status === 'running');

  return (
    <div className="mx-auto flex max-w-[880px] flex-col gap-2">
      <div className="-mx-2 -mt-2 flex items-center lg:-mt-4">
        <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
          <ChevronLeft size={24} />
        </Link>
      </div>
      <h1 className="text-display">Backups</h1>
      <p className="text-caption text-text-muted">
        A backup holds your catalog, reading and listening places, shelves, flashcards and settings.
        Book files live in the library folder; back that up too.
      </p>

      <section aria-labelledby="schedule-h">
        <h2 id="schedule-h" className="group-label">
          Schedule
        </h2>
        <div className="card divide-y divide-border">
          <div className="flex min-h-[72px] items-center gap-4 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-body">{scheduleLabel(data?.schedule ?? null)}</p>
              <p className="text-caption text-text-muted">
                Carrel keeps the last {data?.keepDaily ?? 7} daily and {data?.keepWeekly ?? 4}{' '}
                weekly backups.
              </p>
            </div>
          </div>
          <div className="flex min-h-[72px] items-center gap-4 px-4 py-3" data-testid="offsite">
            <span className="flex w-6 flex-none justify-center text-text-muted">
              {data?.offsite ? (
                <CloudUpload size={22} strokeWidth={1.75} />
              ) : (
                <CloudOff size={22} strokeWidth={1.75} />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-body">
                {data?.offsite ? 'Copied off the server' : 'Only on this server'}
              </p>
              <p className="text-caption text-text-muted">
                {data?.offsite
                  ? 'Each backup is also uploaded to your storage bucket.'
                  : 'A lost disk loses the backups too. Set up a storage bucket (see Deploying in the wiki), or download a backup now and then.'}
              </p>
            </div>
          </div>
        </div>
        <div className="mt-4">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => now.mutate()}
            disabled={busy || now.isPending}
            data-testid="backup-now"
          >
            {busy ? 'Backing up…' : 'Back up now'}
          </button>
        </div>
      </section>

      <section aria-labelledby="list-h">
        <h2 id="list-h" className="group-label">
          Backups
        </h2>
        <div className="card divide-y divide-border" data-testid="backup-list">
          {items.length === 0 && (
            <p className="px-4 py-6 text-caption text-text-muted">No backups yet.</p>
          )}
          {items.map((b) => (
            <div
              key={b.id}
              className="flex min-h-[64px] items-center gap-4 py-3 pr-2 pl-4"
              data-testid="backup-row"
            >
              <div className="min-w-0 flex-1">
                <p className="text-body">
                  {new Date(b.createdAt).toLocaleString(undefined, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </p>
                <p className="text-caption text-text-muted">
                  {KIND[b.kind]}
                  {b.sizeBytes ? ` · ${bytes(b.sizeBytes)}` : ''}
                  {b.status === 'done' && data?.offsite
                    ? b.uploaded
                      ? ' · Copied off the server'
                      : ' · Not copied off the server'
                    : ''}
                </p>
                {b.status === 'failed' && (
                  <p className="flex items-center gap-1.5 text-caption text-warning">
                    <TriangleAlert size={15} /> Didn’t finish: {b.error}
                  </p>
                )}
                {b.status === 'done' && b.uploadError && (
                  <p className="flex items-center gap-1.5 text-caption text-warning">
                    <TriangleAlert size={15} /> Upload failed: {b.uploadError}
                  </p>
                )}
              </div>
              {(b.status === 'queued' || b.status === 'running') && (
                <span className="flex items-center gap-2 text-caption text-text-muted">
                  <Spinner className="!h-4 !w-4" label="" /> Backing up…
                </span>
              )}
              {b.downloadUrl && (
                <a
                  className="iconbtn"
                  href={b.downloadUrl}
                  download
                  aria-label="Download this backup"
                >
                  <Download size={20} />
                </a>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
