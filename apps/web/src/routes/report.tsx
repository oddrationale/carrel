import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronLeft, ImagePlus } from 'lucide-react';
import {
  lastPage,
  MAX_REPORT_TEXT,
  MAX_SCREENSHOT_BYTES,
  REPORT_WORDS as WORDS,
} from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { APP_VERSION } from '../lib/about';
import { useSnack } from '../components/Snackbar';
import { deviceName } from './auth';

const PICTURES = ['image/png', 'image/jpeg', 'image/webp'];
/** Wide enough to read a whole desktop screen. */
const WIDEST = 1600;

/** The picture drawn again, no wider than needed: less is sent and kept, and nothing else that was in the file. */
async function redrawn(file: File): Promise<Blob> {
  const from = await createImageBitmap(file);
  const scale = Math.min(1, WIDEST / from.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(from.width * scale);
  canvas.height = Math.round(from.height * scale);
  canvas.getContext('2d')!.drawImage(from, 0, 0, canvas.width, canvas.height);
  return new Promise((done, failed) =>
    // (A browser that can't write WebP writes PNG.)
    canvas.toBlob((b) => (b ? done(b) : failed(new Error('Not drawn'))), 'image/webp', 0.9),
  );
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** Which book or what a report is about, when it was opened from there. Never in the address. */
    reportAbout?: string;
  }
}

/** "Report a problem": what went wrong, a screenshot if they like, and everything else that goes along. */
export function ReportProblemPage() {
  const status = useQuery({ queryKey: qk.status, queryFn: api.status });
  const about = useLocation({ select: (l) => l.state.reportAbout });
  const [text, setText] = useState(about ? `${about}\n` : '');
  // (Ask Carrel beside this page can change what the report is about. What was typed stays.)
  const [was, setWas] = useState(about);
  if (about !== was) {
    setWas(about);
    if (about) {
      const typed = was && text.startsWith(`${was}\n`) ? text.slice(was.length + 1) : text;
      setText(`${about}\n${typed}`.slice(0, MAX_REPORT_TEXT));
    }
  }
  const router = useRouter();
  const [picture, setPicture] = useState<Blob | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [page] = useState(lastPage);
  const input = useRef<HTMLInputElement>(null);
  const say = useSnack();
  const navigate = useNavigate();
  const preview = useMemo(() => picture && URL.createObjectURL(picture), [picture]);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  const system = deviceName();
  const serverVersion = status.data?.version;
  const send = useMutation({
    // Offline it says so at once, and the text stays: nothing waits to be sent later.
    networkMode: 'always',
    mutationFn: async () => {
      const screenshot = picture ? (await api.upload('screenshot', picture)).id : undefined;
      await api.reportProblem({ text, page, system, appVersion: APP_VERSION, screenshot });
    },
    onSuccess: async () => {
      say(WORDS.sent);
      if (about) router.history.back();
      else await navigate({ to: '/settings' });
    },
    onError: (e) => setWrong(errorMessage(e)),
  });

  const choose = async (file: File | undefined) => {
    if (!file) return;
    const small = PICTURES.includes(file.type) ? await redrawn(file).catch(() => null) : null;
    if (!small) return setWrong(WORDS.notAPicture);
    if (small.size > MAX_SCREENSHOT_BYTES) return setWrong(WORDS.tooLarge);
    setWrong(null);
    setPicture(small);
  };

  return (
    <div className="mx-auto flex w-full max-w-[640px] flex-col gap-2">
      <div className="-mx-2 -mt-2 flex items-center lg:-mt-4">
        {about ? (
          <button
            type="button"
            className="iconbtn"
            aria-label="Back"
            onClick={() => router.history.back()}
          >
            <ChevronLeft size={24} />
          </button>
        ) : (
          <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
            <ChevronLeft size={24} />
          </Link>
        )}
      </div>
      <h1 className="text-display">{WORDS.title}</h1>
      <p className="text-caption text-text-muted">{WORDS.whoSees}</p>

      <form
        className="mt-3 flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setWrong(null);
          send.mutate();
        }}
      >
        <div className="field">
          <label htmlFor="report-text">{WORDS.field}</label>
          <textarea
            id="report-text"
            className="textarea min-h-[140px]"
            value={text}
            maxLength={MAX_REPORT_TEXT}
            onChange={(e) => setText(e.target.value)}
          />
        </div>

        <input
          ref={input}
          type="file"
          accept={PICTURES.join(',')}
          className="hidden"
          data-testid="report-file"
          onChange={(e) => {
            void choose(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        {preview ? (
          <div className="flex flex-col items-start gap-2">
            <img
              src={preview}
              alt="Your screenshot"
              className="max-h-64 max-w-full rounded-sm border border-border"
            />
            <button type="button" className="btn btn-sm" onClick={() => setPicture(null)}>
              {WORDS.removeScreenshot}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-sm self-start"
            onClick={() => input.current?.click()}
          >
            <ImagePlus size={18} /> {WORDS.addScreenshot}
          </button>
        )}

        <section aria-labelledby="also-h">
          <h2 id="also-h" className="group-label">
            {WORDS.alsoSent}
          </h2>
          <dl className="card divide-y divide-border" data-testid="also-sent">
            {[
              [WORDS.appVersion, APP_VERSION],
              [WORDS.serverVersion, serverVersion ?? '…'],
              ['Browser', system],
              [WORDS.page, page],
            ].map(([name, value]) => (
              <div key={name} className="flex justify-between gap-4 px-4 py-3">
                <dt className="text-caption text-text-muted">{name}</dt>
                <dd className="text-right text-caption">{value}</dd>
              </div>
            ))}
          </dl>
        </section>

        {wrong && (
          <p role="alert" className="text-caption text-danger">
            {wrong}
          </p>
        )}
        <button
          type="submit"
          className="btn btn-primary self-start"
          disabled={!text.trim() || send.isPending}
        >
          {WORDS.send}
        </button>
      </form>
    </div>
  );
}
