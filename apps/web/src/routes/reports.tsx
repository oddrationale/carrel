import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { REPORT_WORDS, type ProblemReport, type ProblemReportsResponse } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { dateAndTime } from '../lib/format';
import { useSnack } from '../components/Snackbar';
import { Dialog } from '../components/Dialog';
import { PageLoading } from '../components/ui';

/** One line for Settings. */
export function reportsLine(data: ProblemReportsResponse | undefined): string {
  if (!data) return ' ';
  const open = data.items.filter((r) => !r.done).length;
  return open ? `${open} open` : 'No open reports';
}

/** What people reported, for whoever runs the server. */
export function ReportsPage() {
  const qc = useQueryClient();
  const say = useSnack();
  const reports = useQuery({ queryKey: qk.reports, queryFn: api.problemReports });
  const [deleting, setDeleting] = useState<ProblemReport | null>(null);
  const changed = {
    onSettled: () => qc.invalidateQueries({ queryKey: qk.reports }),
    onError: (e: unknown) => say(errorMessage(e)),
  };
  const mark = useMutation({
    mutationFn: (r: ProblemReport) => api.setReportDone(r.id, !r.done),
    ...changed,
  });
  const remove = useMutation({
    mutationFn: (r: ProblemReport) => api.deleteReport(r.id),
    ...changed,
    onSuccess: () => setDeleting(null),
  });

  if (reports.isPending) return <PageLoading />;
  const items = reports.data?.items ?? [];

  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-4">
      <div className="-mx-2 -mt-2 -mb-2 flex items-center lg:-mt-4">
        <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
          <ChevronLeft size={24} />
        </Link>
      </div>
      <h1 className="text-display">Problem reports</h1>
      {reports.isError && (
        <p role="alert" className="text-caption text-danger">
          {errorMessage(reports.error)}
        </p>
      )}
      {reports.isSuccess && items.length === 0 && (
        <p className="text-body text-text-muted">No reports.</p>
      )}
      {items.map((r) => (
        <article key={r.id} className="card flex flex-col gap-3 p-4" data-testid="report">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-heading break-words">{r.from.name}</h2>
            <span className="text-caption text-text-muted">{dateAndTime(r.createdAt)}</span>
            {r.done && <span className="tag">Done</span>}
          </div>
          <p className="text-body break-words whitespace-pre-wrap">{r.text}</p>
          <p className="text-caption text-text-muted">
            {REPORT_WORDS.page}: {r.page} · {r.system} · {REPORT_WORDS.appVersion} {r.appVersion} ·{' '}
            {REPORT_WORDS.serverVersion} {r.serverVersion}
          </p>
          {r.screenshot && (
            <a
              href={api.reportScreenshotUrl(r.id)}
              target="_blank"
              rel="noreferrer"
              className="self-start"
            >
              <img
                src={api.reportScreenshotUrl(r.id)}
                alt="Screenshot"
                loading="lazy"
                className="max-h-64 max-w-full rounded-sm border border-border"
              />
            </a>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => mark.mutate(r)}
              disabled={mark.isPending}
            >
              {r.done ? 'Reopen' : 'Mark done'}
            </button>
            <button type="button" className="btn btn-sm btn-text" onClick={() => setDeleting(r)}>
              Delete
            </button>
          </div>
        </article>
      ))}

      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete this report?"
        footer={
          <>
            <span className="flex-1" />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setDeleting(null)}
              data-autofocus
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={() => deleting && remove.mutate(deleting)}
              disabled={remove.isPending}
            >
              Delete
            </button>
          </>
        }
      >
        <p className="text-body">
          {deleting?.screenshot
            ? 'The report and its screenshot are permanently deleted.'
            : 'The report is permanently deleted.'}
        </p>
      </Dialog>
    </div>
  );
}
