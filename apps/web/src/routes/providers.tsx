import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, KeyRound, TriangleAlert } from 'lucide-react';
import type { AiKeyTestResponse, Settings } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { Dialog } from '../components/Dialog';
import { useSnack } from '../components/Snackbar';
import { PageLoading, ProgressBar, Spinner } from '../components/ui';
import { spendingLine, usd, usdCents } from '../lib/money';

/** Settings → Librarian → Providers and spending: the OpenRouter key and the monthly limit. */
export function ProvidersPage() {
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings });
  const spending = useQuery({
    queryKey: qk.spending,
    queryFn: api.spending,
    refetchInterval: (q) => (q.state.data?.running.length ? 5000 : false),
  });
  if (settings.isPending) return <PageLoading />;
  const s = settings.data;
  if (!s) return null;
  const month = new Date().toLocaleDateString('en-US', { month: 'long' });

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-2">
      <div className="-mx-2 -mt-2 flex items-center lg:-mt-4">
        <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
          <ChevronLeft size={24} />
        </Link>
      </div>
      <h1 className="text-display">Providers and spending</h1>
      <p className="max-w-[60ch] text-body text-text-muted">
        Carrel uses OpenRouter for its AI features: narration now, the librarian later. You pay
        OpenRouter directly; Carrel keeps count and stays inside your limit.
      </p>

      <section aria-labelledby="or-h">
        <h2 id="or-h" className="group-label">
          OpenRouter
        </h2>
        <div className="card overflow-hidden">
          <KeyPanel settings={s} />
        </div>
      </section>

      <section aria-labelledby="sp-h">
        <h2 id="sp-h" className="group-label">
          Spending in {month}
        </h2>
        <div className="card divide-y divide-border overflow-hidden">
          <div className="flex flex-col gap-3 px-4 py-4">
            {spending.data ? (
              <>
                <p className="text-heading" data-testid="spending-total">
                  {spendingLine(spending.data.monthUsd, spending.data.limitUsd)}
                </p>
                <ProgressBar
                  fraction={
                    spending.data.limitUsd ? spending.data.monthUsd / spending.data.limitUsd : 1
                  }
                  label="Spent this month"
                />
                <p className="text-caption text-text-muted">
                  {usdCents(spending.data.leftUsd)} left this month
                  {spending.data.running.length > 0 &&
                    ` · includes ${usdCents(spending.data.running.reduce((t, r) => t + r.spentUsd, 0))} so far for the audiobook being made`}
                </p>
              </>
            ) : spending.isError ? (
              <p className="text-caption text-danger">{errorMessage(spending.error)}</p>
            ) : (
              <Spinner />
            )}
          </div>
          <LimitField limit={s.monthlyLimitUsd} />
        </div>
        <p className="px-1 pt-3 text-caption text-text-muted">
          You approve audiobook costs first. Chats and AI-made cards use your monthly budget.
        </p>
      </section>
    </div>
  );
}

function KeyPanel({ settings: s }: { settings: Settings }) {
  const qc = useQueryClient();
  const say = useSnack();
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [test, setTest] = useState<AiKeyTestResponse | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.settings });
    void qc.invalidateQueries({ queryKey: ['ai'] });
  };

  const runTest = useMutation({
    mutationFn: () => api.testAiKey(),
    onMutate: () => setTest(null),
    onSuccess: (r) => setTest(r),
    onError: (e) => setTest({ ok: false, message: errorMessage(e) }),
  });
  const save = useMutation({
    mutationFn: async (k: string) => {
      await api.setAiKey(k);
      return api
        .testAiKey()
        .catch((e) => ({ ok: false, message: errorMessage(e) }) as AiKeyTestResponse);
    },
    onSuccess: (r) => {
      setEditing(false);
      setKey('');
      setTest(r);
      refresh();
      if (!r.ok) return;
      if (s.aiEnabled) say('Key saved. It works.');
      else
        say('Key saved. It works.', 'Turn on AI', () =>
          api
            .updateSettings({ aiEnabled: true })
            .then((n) => {
              qc.setQueryData(qk.settings, n);
              say('AI features are on.');
            })
            .catch((e) => say(errorMessage(e))),
        );
    },
    onError: (e) => setErr(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteAiKey(),
    onSuccess: () => {
      setConfirmRemove(false);
      setTest(null);
      refresh();
      say('Key removed. AI features are off.');
    },
    onError: (e) => say(errorMessage(e)),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const k = key.trim();
    if (!k) return setErr('Paste your OpenRouter key.');
    if (k.length < 20 || /\s/.test(k))
      return setErr('That doesn’t look like an OpenRouter key. They start with “sk-or-”.');
    setErr(null);
    save.mutate(k);
  };

  const testLine = runTest.isPending ? (
    <p className="flex items-center gap-2 text-caption text-text-muted" role="status">
      <Spinner className="!h-4 !w-4" label="" /> Checking with OpenRouter…
    </p>
  ) : test ? (
    test.ok ? (
      <p
        className="flex items-center gap-1.5 text-caption text-primary"
        role="status"
        data-testid="key-test"
      >
        <Check size={16} className="flex-none" /> The key works
        {test.label ? ` (“${test.label}”)` : ''}. Testing it costs nothing.
      </p>
    ) : (
      <p
        className="flex items-start gap-1.5 text-caption text-warning"
        role="status"
        data-testid="key-test"
      >
        <TriangleAlert size={16} className="mt-0.5 flex-none" />{' '}
        {test.message || 'OpenRouter didn’t accept the key.'}
      </p>
    )
  ) : null;

  if (!s.openrouterKeySet || editing) {
    return (
      <form className="flex flex-col gap-3 px-4 py-4" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="or-key">
            {editing ? 'New OpenRouter API key' : 'OpenRouter API key'}
          </label>
          <input
            id="or-key"
            className="input font-mono text-[15px]"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="sk-or-v1-…"
            value={key}
            autoFocus={editing}
            onChange={(e) => (setKey(e.target.value), setErr(null))}
            aria-invalid={!!err}
            aria-describedby="or-key-hint"
            data-testid="key-input"
          />
          {err ? (
            <p className="err">{err}</p>
          ) : (
            <p id="or-key-hint" className="text-caption text-text-muted">
              Make one at openrouter.ai under Keys. Carrel stores it encrypted on your server and
              never shows it again.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            className="btn btn-sm btn-primary"
            disabled={save.isPending}
            data-testid="key-save"
          >
            {save.isPending ? <Spinner className="!h-4 !w-4" label="Saving" /> : null} Save key
          </button>
          {editing && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => (setEditing(false), setKey(''), setErr(null))}
            >
              Cancel
            </button>
          )}
        </div>
        {!editing && testLine}
      </form>
    );
  }

  return (
    <div className="flex flex-col gap-3 px-4 py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span className="flex w-6 flex-none justify-center text-text-muted">
          <KeyRound size={22} strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-body">API key</p>
          <p className="truncate text-caption text-text-muted" data-testid="key-hint">
            {s.openrouterKeyFromEnv
              ? 'Set on the server (OPENROUTER_API_KEY)'
              : `${s.openrouterKeyHint ?? 'Saved'} · stored encrypted on your server`}
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 pl-10 sm:w-auto sm:pl-0">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => runTest.mutate()}
            disabled={runTest.isPending}
            data-testid="key-test-btn"
          >
            Test
          </button>
          {!s.openrouterKeyFromEnv && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => (setEditing(true), setTest(null))}
              >
                Replace
              </button>
              <button
                type="button"
                className="btn btn-sm btn-text !text-danger"
                onClick={() => setConfirmRemove(true)}
              >
                Remove
              </button>
            </>
          )}
        </div>
      </div>
      {testLine && <div className="sm:pl-10">{testLine}</div>}
      <Dialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        title="Remove the OpenRouter key?"
        footer={
          <>
            <span className="flex-1" />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setConfirmRemove(false)}
              data-autofocus
            >
              Keep it
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={() => remove.mutate()}
              disabled={remove.isPending}
            >
              Remove
            </button>
          </>
        }
      >
        <p className="text-body">
          AI features turn off until you add a key again. Audiobooks Carrel has already made stay in
          your library.
        </p>
      </Dialog>
    </div>
  );
}

function LimitField({ limit }: { limit: number }) {
  const qc = useQueryClient();
  const say = useSnack();
  const [value, setValue] = useState(String(limit));
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setValue(String(limit)), [limit]);
  const save = useMutation({
    mutationFn: (n: number) => api.updateSettings({ monthlyLimitUsd: n }),
    onSuccess: (s) => {
      qc.setQueryData(qk.settings, s);
      void qc.invalidateQueries({ queryKey: qk.spending });
      say(`Your monthly limit is now ${usd(s.monthlyLimitUsd)}.`);
    },
    onError: (e) => setErr(errorMessage(e)),
  });
  const n = Number(value.replace(/[$,\s]/g, ''));
  const changed = value.trim() !== '' && n !== limit;
  return (
    <form
      className="flex flex-col gap-2 px-4 py-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!Number.isFinite(n) || n < 0 || n > 100_000 || value.trim() === '')
          return setErr('Use an amount from $0 to $100,000.');
        setErr(null);
        save.mutate(Math.round(n * 100) / 100);
      }}
    >
      <label htmlFor="limit" className="text-body">
        Monthly limit
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-[160px]">
          <span
            className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-text-muted"
            aria-hidden
          >
            $
          </span>
          <input
            id="limit"
            className="input !pl-8 tabular"
            inputMode="decimal"
            value={value}
            onChange={(e) => (setValue(e.target.value), setErr(null))}
            aria-invalid={!!err}
            aria-describedby="limit-hint"
            data-testid="limit-input"
          />
        </div>
        {changed && (
          <button
            type="submit"
            className="btn btn-sm btn-primary"
            disabled={save.isPending}
            data-testid="limit-save"
          >
            Save
          </button>
        )}
      </div>
      {err ? (
        <p className="err">{err}</p>
      ) : (
        <p id="limit-hint" className="text-caption text-text-muted">
          A month’s AI spending stops here. An audiobook you approve may go past it, up to the
          amount you approved.
        </p>
      )}
    </form>
  );
}
