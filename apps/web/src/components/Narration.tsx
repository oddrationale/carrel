import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AudioLines, Info, Pause, Play, TriangleAlert } from 'lucide-react';
import type {
  BookDetail,
  Edition,
  Job,
  NarrationEstimate,
  Voice,
  VoiceGroup,
} from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { Dialog } from './Dialog';
import { useSnack } from './Snackbar';
import { ProgressBar, Spinner } from './ui';
import { audio } from '../audio/engine';
import { aboutMinutes, aboutUsd, characters, usd, usdCents } from '../lib/money';
import { pct } from '../lib/format';

const PROVIDER_NAME: Record<string, string> = {
  elevenlabs: 'ElevenLabs',
  fish: 'Fish Audio',
  microsoft: 'Microsoft',
};

export function activeNarration(book: BookDetail): Job | undefined {
  return book.jobs.find(
    (j) =>
      j.kind === 'narration' &&
      (j.status === 'queued' || j.status === 'running' || j.status === 'paused'),
  );
}

function setBookJob(qc: ReturnType<typeof useQueryClient>, bookId: string, job: Job) {
  qc.setQueryData<BookDetail>(qk.book(bookId), (old) => {
    if (!old) return old;
    const rest = old.jobs.filter((j) => j.id !== job.id);
    const active = job.status === 'queued' || job.status === 'running' || job.status === 'paused';
    return { ...old, jobs: active ? [job, ...rest] : rest };
  });
}

// ------------------------------------------------------------------------------------------ job card

/** The tonal card on the book page while an audiobook is being made: progress, money, Stop, and approval when paused. */
export function NarrationJobCard({ book, job }: { book: BookDetail; job: Job }) {
  const qc = useQueryClient();
  const say = useSnack();
  const [asking, setAsking] = useState(false);
  const [stopping, setStopping] = useState(false);
  const spending = useQuery({ queryKey: qk.spending, queryFn: api.spending });
  const spent = job.spentUsd ?? 0;
  const ceiling = job.ceilingUsd ?? 0;
  const progress = job.progress ?? 0;
  const paused = job.status === 'paused';
  const suggested = job.suggestedCeilingUsd ?? Math.floor(ceiling) + 1;
  // What a new ceiling would let this job spend on top of what it has spent, against what's left this month.
  const left = spending.data?.leftUsd;
  const pausedOverLimit =
    paused && job.pauseReason === 'ceiling' && left != null && suggested - spent > left + 1e-9;
  const hasOtherAudiobook = book.editions.some((e) => e.kind === 'audiobook');

  // Paused because OpenRouter ran out of credit or failed: resume with the same ceiling.
  const stalled = paused && (job.pauseReason === 'credits' || job.pauseReason === 'error');
  const approve = useMutation({
    mutationFn: () => api.approveCeiling(job.id, stalled ? ceiling : suggested),
    onSuccess: (j) => {
      setBookJob(qc, book.id, j);
      void qc.invalidateQueries({ queryKey: qk.spending });
      say(stalled ? 'Carrying on.' : `Carrying on, up to ${usd(suggested, { whole: true })}.`);
    },
    onError: (e) => say(errorMessage(e)),
  });
  const stop = useMutation({
    mutationFn: () => api.cancelJob(job.id),
    onSuccess: (j) => {
      setAsking(false);
      if (j.status === 'cancelled') setBookJob(qc, book.id, j);
      else setStopping(true);
      void qc.invalidateQueries({ queryKey: qk.spending });
      say(`Stopped. The ${usdCents(j.spentUsd ?? spent)} already spent isn’t refunded.`);
    },
    onError: (e) => say(errorMessage(e)),
  });

  const parts: string[] = [];
  let title = 'Making a new audiobook';
  if (stopping) parts.push('Stopping…');
  else if (paused) {
    title =
      job.pauseReason === 'credits'
        ? 'Paused: OpenRouter is out of credit'
        : job.pauseReason === 'error'
          ? 'Paused: the voice service had a problem'
          : 'Paused: it reached its limit';
    parts.push(
      `${pct(progress)}% done`,
      `${usdCents(spent)} of the ${usd(ceiling, { whole: true })} you approved`,
    );
  } else if (job.status === 'queued') {
    parts.push(
      progress > 0 ? `${pct(progress)}%` : 'Starting',
      `${usdCents(spent)} so far`,
      `up to ${usd(ceiling, { whole: true })}`,
    );
  } else {
    parts.push(
      `${pct(progress)}%`,
      `${usdCents(spent)} so far`,
      `up to ${usd(ceiling, { whole: true })}`,
    );
    if (job.minutesLeft != null) parts.push(`${aboutMinutes(job.minutesLeft)} left`);
  }

  return (
    <div
      className="tonal-card flex flex-col gap-2 py-3 pr-2 pl-4"
      role="status"
      aria-live="polite"
      data-testid="job-card"
      data-status={job.status}
    >
      <div className="flex items-center gap-3">
        <AudioLines size={22} strokeWidth={1.75} className="flex-none text-primary" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-body-strong">{title}</span>
          <span className="text-caption text-text-muted" data-testid="job-caption">
            {parts.join(' · ')}
          </span>
        </div>
        {!stopping && !paused && (
          <button
            type="button"
            className="btn btn-sm btn-text flex-none"
            onClick={() => setAsking(true)}
            data-testid="job-stop"
          >
            Stop
          </button>
        )}
      </div>
      {stalled && (
        <div className="flex flex-col gap-3 pr-2 pt-1 sm:pl-[34px]">
          <p className="text-caption" data-testid="stalled-text">
            {job.pauseReason === 'credits'
              ? 'Add credit to your OpenRouter account, then resume.'
              : `It said: “${job.error ?? 'Something went wrong'}”. Try again in a while.`}{' '}
            The audio made so far is kept, so nothing is paid for twice.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => approve.mutate()}
              disabled={approve.isPending}
              data-testid="job-resume"
            >
              {job.pauseReason === 'credits' ? 'Resume' : 'Try again'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setAsking(true)}
              data-testid="job-stop"
            >
              Stop
            </button>
          </div>
        </div>
      )}
      {paused && !stalled && (
        <div className="flex flex-col gap-3 pr-2 pt-1 sm:pl-[34px]">
          <p className="text-caption">
            The next part would cost more than you approved, so Carrel stopped and is asking again.{' '}
            {usd(suggested, { whole: true })} in all should finish it.
          </p>
          {pausedOverLimit && left != null && (
            <p className="callout-warn" data-testid="paused-over-limit">
              <TriangleAlert size={18} aria-hidden />
              <span>
                That’s over your {usd(spending.data!.limitUsd)} monthly limit ({usdCents(left)}{' '}
                left). Approving lets this one job spend up to {usd(suggested, { whole: true })}.
              </span>
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => approve.mutate()}
              disabled={approve.isPending}
              data-testid="approve-ceiling"
            >
              Approve up to {usd(suggested, { whole: true })}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setAsking(true)}
              data-testid="job-stop"
            >
              Stop
            </button>
          </div>
        </div>
      )}
      <div className="pr-2 pb-1">
        <ProgressBar fraction={progress} label="Audiobook progress" />
      </div>

      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Stop making the audiobook?"
        footer={
          <div className="flex w-full flex-wrap gap-3">
            <button
              type="button"
              className="btn btn-danger-outline flex-[1_1_120px]"
              onClick={() => stop.mutate()}
              disabled={stop.isPending}
              data-testid="stop-confirm"
            >
              Stop
            </button>
            <button
              type="button"
              className="btn btn-primary flex-[1_1_120px]"
              onClick={() => setAsking(false)}
              data-autofocus
            >
              Keep going
            </button>
          </div>
        }
      >
        <p className="text-body text-text-muted" data-testid="stop-text">
          {pct(progress)}% complete. Stopping discards the new audio, and the {usdCents(spent)}{' '}
          already spent isn’t refunded.
          {hasOtherAudiobook ? ' Your existing audiobook stays.' : ''}
        </p>
      </Dialog>
    </div>
  );
}

// ------------------------------------------------------------------------------------------ make one

type Step = 'voice' | 'approve';

/** Book page ⋯ → Make a new audiobook: choose a voice (with a preview), then approve the cost. */
export function MakeAudiobookDialog({
  book,
  ebook,
  open,
  onClose,
}: {
  book: BookDetail;
  ebook: Edition;
  open: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const say = useSnack();
  const voices = useQuery({
    queryKey: qk.voices,
    queryFn: api.voices,
    enabled: open,
    staleTime: 10 * 60_000,
  });
  const spending = useQuery({ queryKey: qk.spending, queryFn: api.spending, enabled: open });
  const [step, setStep] = useState<Step>('voice');
  const [voiceId, setVoiceId] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<NarrationEstimate | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const preview = usePreview();

  const groups = voices.data?.groups ?? [];
  const all = groups.flatMap((g) => g.voices.map((v) => ({ v, g })));
  const chosen = all.find((x) => x.v.id === voiceId) ?? all[0];

  useEffect(() => {
    if (!open) {
      preview.stop();
      setStep('voice');
      setEstimate(null);
      setErr(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const estimateM = useMutation({
    mutationFn: (v: Voice) =>
      api.estimateNarration(book.id, { ebookEditionId: ebook.id, model: v.model, voice: v.voice }),
    onMutate: () => setErr(null),
    onSuccess: (e) => {
      preview.stop();
      setEstimate(e);
      setStep('approve');
    },
    onError: (e) => setErr(errorMessage(e)),
  });
  const start = useMutation({
    mutationFn: (estimateId: string) => api.startNarration(estimateId),
    onSuccess: (job) => {
      setBookJob(qc, book.id, job);
      void qc.invalidateQueries({ queryKey: qk.spending });
      onClose();
      say(
        `Making the audiobook, up to ${usd(job.ceilingUsd ?? estimate?.ceilingUsd ?? 0, { whole: true })}. Carrel will tell you when it’s ready.`,
      );
    },
    onError: (e) => {
      if (
        e instanceof ApiError &&
        (e.code === 'estimate_expired' || e.code === 'estimate_used') &&
        chosen
      )
        estimateM.mutate(chosen.v);
      else setErr(errorMessage(e));
    },
  });

  const hasAudiobook = book.editions.some((e) => e.kind === 'audiobook');
  const close = () => {
    preview.stop();
    onClose();
  };

  if (step === 'approve' && estimate && chosen) {
    const provider = PROVIDER_NAME[chosen.g.provider] ?? chosen.g.provider;
    return (
      <Dialog
        open={open}
        onClose={close}
        title="Make a new audiobook?"
        width={560}
        footer={
          <div className="flex w-full flex-wrap gap-3">
            <button
              type="button"
              className="btn flex-[1_1_100px]"
              onClick={() => (setStep('voice'), setErr(null))}
            >
              Back
            </button>
            <button
              type="button"
              className="btn btn-primary flex-[1.4_1_160px]"
              onClick={() => start.mutate(estimate.estimateId)}
              disabled={start.isPending}
              data-testid="approve-btn"
              data-autofocus
            >
              {start.isPending && <Spinner className="!h-4 !w-4" label="" />}
              Approve up to {usd(estimate.ceilingUsd, { whole: true })}
            </button>
          </div>
        }
      >
        <div className="flex flex-col gap-4" data-testid="approve-sheet">
          <p className="-mt-1 text-body text-text-muted">
            {book.title},{' '}
            {estimate.chapters === 1 ? 'one chapter' : `all ${estimate.chapters} chapters`}
            {estimate.audioMinutes ? `, ${aboutMinutes(estimate.audioMinutes)} long` : ''}.
            {hasAudiobook ? ' Your current audiobook stays.' : ''}
          </p>
          <div className="flex flex-col gap-1 rounded-[16px] bg-surface-2 p-4 dark:bg-[#26262b]">
            <span className="text-label tracking-[0.08em] text-text-muted uppercase">
              Estimated cost
            </span>
            <span
              className="text-[34px] leading-10 font-semibold tracking-[-0.02em]"
              data-testid="estimate"
            >
              {aboutUsd(estimate.costUsd)}
            </span>
            <span className="text-caption text-text-muted">
              {provider} · {chosen.v.name} · {characters(estimate.characters)} ·{' '}
              {aboutMinutes(estimate.minutes)} to make
            </span>
          </div>
          {estimate.overLimit ? (
            <p className="callout-warn" data-testid="over-limit">
              <TriangleAlert size={18} aria-hidden />
              <span>
                That’s over your {spending.data ? `${usd(spending.data.limitUsd)} ` : ''}monthly
                limit ({usdCents(estimate.monthLeftUsd)} left). Approving lets this one job spend up
                to {usd(estimate.ceilingUsd, { whole: true })}. If it would cost more, Carrel stops
                and asks again.
              </span>
            </p>
          ) : (
            <p className="text-caption text-text-muted" data-testid="month-left">
              {usdCents(estimate.monthLeftUsd)} left this month. If it would cost more than{' '}
              {usd(estimate.ceilingUsd, { whole: true })}, Carrel stops and asks again.
            </p>
          )}
          <p className="flex items-start gap-3 text-caption text-text-muted">
            <Info size={18} className="mt-0.5 flex-none" aria-hidden />
            <span>
              Only the book’s text goes to {provider}. Carrel builds the audiobook on your server,
              in the background, and tells you when it’s ready.
              {chosen.g.priceIsEstimate
                ? ' The price is Carrel’s own estimate: OpenRouter’s price list couldn’t be read.'
                : ''}
            </span>
          </p>
          {err && <p className="err text-caption text-danger">{err}</p>}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Make a new audiobook"
      closeButton
      width={600}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!chosen || estimateM.isPending}
            onClick={() => chosen && estimateM.mutate(chosen.v)}
            data-testid="voice-next"
          >
            {estimateM.isPending && <Spinner className="!h-4 !w-4" label="" />}
            See the cost
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-2" data-testid="voice-sheet">
        <p className="-mt-1 text-body text-text-muted">
          Carrel reads the ebook aloud in the voice you choose, and the text follows along as it
          plays.{hasAudiobook ? ' Your current audiobook stays.' : ''}
        </p>
        {voices.isPending && (
          <div className="flex justify-center py-10">
            <Spinner label="Loading voices" />
          </div>
        )}
        {voices.isError && (
          <p className="py-6 text-caption text-danger">
            {errorMessage(voices.error, 'The voices couldn’t be loaded.')}
          </p>
        )}
        <div role="radiogroup" aria-label="Voice" className="flex flex-col">
          {groups.map((g) => (
            <VoiceGroupList
              key={g.provider}
              group={g}
              chosenId={chosen?.v.id}
              onChoose={setVoiceId}
              preview={preview}
            />
          ))}
        </div>
        {groups.length > 0 && (
          <p className="pt-1 text-caption text-text-muted">
            A preview is one sentence and costs a fraction of a cent, counted in this month’s
            spending.
          </p>
        )}
        {(err || preview.error) && (
          <p className="text-caption text-danger" role="alert">
            {err || preview.error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** "$0.04", "$0.015" per 1,000 characters */
function perThousand(n: number): string {
  const t = n.toFixed(3);
  return '$' + (t.endsWith('0') ? n.toFixed(2) : t);
}

function VoiceGroupList({
  group,
  chosenId,
  onChoose,
  preview,
}: {
  group: VoiceGroup;
  chosenId?: string;
  onChoose: (id: string) => void;
  preview: Preview;
}) {
  const model = group.models.find((m) => m.default) ?? group.models[0];
  return (
    <section className="flex flex-col" aria-label={group.label}>
      <div className="pt-4 pb-1">
        <h3 className="text-group-label">{group.label}</h3>
        <p className="text-caption text-text-muted">
          {model?.name ? `${model.name} · ` : ''}
          {perThousand(group.pricePer1kUsd)} per 1,000 characters
          {group.priceIsEstimate ? ' (estimate)' : ''}
        </p>
      </div>
      <div className="-mx-6 grid grid-cols-1 sm:grid-cols-2">
        {group.voices.map((v) => {
          const on = v.id === chosenId;
          const state = preview.stateOf(v.id);
          return (
            <div
              key={v.id}
              className={`flex items-center gap-1 pr-3 pl-6 ${on ? 'bg-tonal' : 'hover:bg-surface-2'}`}
            >
              <button
                type="button"
                role="radio"
                aria-checked={on}
                className="flex min-h-14 min-w-0 flex-1 items-center gap-4 text-left"
                onClick={() => onChoose(v.id)}
                data-testid="voice-option"
              >
                <span
                  className={`flex h-5 w-5 flex-none items-center justify-center rounded-full ${on ? 'shadow-[inset_0_0_0_2px_var(--color-primary)]' : 'shadow-[inset_0_0_0_2px_var(--color-outline)]'}`}
                >
                  {on && <span className="h-2.5 w-2.5 rounded-full bg-primary" />}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-body">{v.name}</span>
                  <span className="truncate text-caption text-text-muted">{v.accent}</span>
                </span>
              </button>
              <button
                type="button"
                className="iconbtn iconbtn-sm"
                aria-label={
                  state === 'playing' ? `Stop the preview of ${v.name}` : `Preview ${v.name}`
                }
                onClick={() =>
                  state === 'playing' ? preview.stop() : (onChoose(v.id), preview.play(v))
                }
                data-testid="voice-preview"
              >
                {state === 'loading' ? (
                  <Spinner className="!h-4 !w-4" label="" />
                ) : state === 'playing' ? (
                  <Pause size={18} />
                ) : (
                  <Play size={18} />
                )}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------ previews

interface Preview {
  play: (v: Voice) => void;
  stop: () => void;
  stateOf: (id: string) => 'idle' | 'loading' | 'playing';
  error: string | null;
}

/** One short spoken sample at a time; samples are kept for the session (the server caches them too). */
function usePreview(): Preview {
  const qc = useQueryClient();
  const cache = useRef(new Map<string, string>());
  const el = useRef<HTMLAudioElement | null>(null);
  const [cur, setCur] = useState<{ id: string; state: 'loading' | 'playing' } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const token = useRef(0);

  const stop = () => {
    token.current++;
    el.current?.pause();
    setCur(null);
  };
  useEffect(
    () => () => {
      el.current?.pause();
      cache.current.forEach((u) => URL.revokeObjectURL(u));
    },
    [],
  );

  const play = async (v: Voice) => {
    stop();
    const my = ++token.current;
    setError(null);
    audio.pause();
    let url = cache.current.get(v.id);
    if (!url) {
      setCur({ id: v.id, state: 'loading' });
      try {
        const blob = await api.previewVoice({ model: v.model, voice: v.voice });
        url = URL.createObjectURL(blob);
        cache.current.set(v.id, url);
        void qc.invalidateQueries({ queryKey: qk.spending });
      } catch (e) {
        if (my !== token.current) return;
        setCur(null);
        setError(
          e instanceof ApiError && e.code === 'monthly_limit'
            ? 'This month’s AI spending has reached your limit, so previews are off until next month or a higher limit.'
            : errorMessage(e, 'The preview couldn’t be played.'),
        );
        return;
      }
    }
    if (my !== token.current) return;
    const a = el.current ?? new Audio();
    el.current = a;
    a.src = url;
    a.onended = () => my === token.current && setCur(null);
    a.onerror = () =>
      my === token.current && (setCur(null), setError('The preview couldn’t be played.'));
    setCur({ id: v.id, state: 'playing' });
    a.play().catch(() => my === token.current && setCur(null));
  };

  return {
    play: (v) => void play(v),
    stop,
    stateOf: (id) => (cur?.id === id ? cur.state : 'idle'),
    error,
  };
}
