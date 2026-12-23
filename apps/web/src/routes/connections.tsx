import { useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppWindow, Check, ChevronLeft, Copy, KeyRound, Plus, Share2 } from 'lucide-react';
import {
  connectedBy,
  connectHint,
  scopeDetail,
  scopeLabel,
  type AccessToken,
  type CreateAccessTokenResponse,
  type TokenActivityItem,
  type TokenScope,
} from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { Dialog } from '../components/Dialog';
import { useSnack } from '../components/Snackbar';
import { PageLoading, Spinner } from '../components/ui';
import { ago, plural } from '../lib/format';

const NBSP = ' ';

/** One line for Settings: "2 connections · used 3 hours ago". */
export function connectionsLine(tokens: AccessToken[] | undefined): string {
  if (!tokens) return NBSP;
  if (!tokens.length) return 'Use your library from Claude, ChatGPT or Codex';
  const last = tokens
    .map((t) => t.lastUsedAt)
    .filter((t): t is string => !!t)
    .sort()
    .at(-1);
  return `${plural(tokens.length, 'connection')} · ${last ? `used ${ago(last)}` : 'not used yet'}`;
}

/** Settings → Connections: the MCP address, signed-in apps, access tokens, and what agents changed. */
export function ConnectionsPage() {
  const info = useQuery({ queryKey: qk.connections, queryFn: api.connections });
  const tokens = useQuery({ queryKey: qk.tokens, queryFn: api.accessTokens });
  const activity = useQuery({ queryKey: qk.tokenActivity, queryFn: api.tokenActivity });
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings });
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<AccessToken | null>(null);

  if (info.isPending || tokens.isPending) return <PageLoading />;
  if (!info.data || !tokens.data)
    return <p className="text-body text-danger">{errorMessage(info.error ?? tokens.error)}</p>;
  const { mcpUrl, signIn } = info.data;
  const apps = tokens.data.items.filter((t) => t.kind === 'app');
  const items = tokens.data.items.filter((t) => t.kind !== 'app');

  const changes = activity.data?.items ?? [];

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-2">
      <div className="-mx-2 -mt-2 flex items-center lg:-mt-4">
        <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
          <ChevronLeft size={24} />
        </Link>
      </div>
      <h1 className="text-display">Connections</h1>
      <p className="max-w-[60ch] text-body text-text-muted">
        Let an AI agent you already use look things up in your library, make flashcards and write
        notes.
      </p>

      <section aria-labelledby="mcp-h">
        <h2 id="mcp-h" className="group-label">
          MCP address
        </h2>
        <div className="card flex flex-col gap-3 px-4 py-4" data-testid="mcp-address">
          <Code code={mcpUrl} label="the MCP address" />
          <p className="text-caption text-text-muted">{connectHint(!!signIn)}</p>
        </div>
      </section>

      {apps.length > 0 && (
        <section aria-labelledby="apps-h">
          <h2 id="apps-h" className="group-label">
            Connected
          </h2>
          <div className="card divide-y divide-border overflow-hidden" data-testid="app-list">
            {apps.map((t) => (
              <ConnectionRow key={t.id} item={t} onRevoke={() => setRevoking(t)} />
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="tok-h">
        <h2 id="tok-h" className="group-label">
          Access tokens
        </h2>
        <div className="card divide-y divide-border overflow-hidden" data-testid="token-list">
          {items.map((t) => (
            <ConnectionRow key={t.id} item={t} onRevoke={() => setRevoking(t)} />
          ))}
          <div className="flex min-h-[72px] items-center gap-4 py-3 pr-3 pl-4">
            <p className="min-w-0 flex-1 text-caption text-text-muted">
              For scripts, and for agents that can’t sign in.
            </p>
            <button
              type="button"
              className="btn btn-sm flex-none"
              onClick={() => setCreating(true)}
              data-testid="token-new"
            >
              <Plus size={18} /> New token
            </button>
          </div>
        </div>
      </section>

      {changes.length > 0 && (
        <section aria-labelledby="act-h">
          <h2 id="act-h" className="group-label">
            Recent changes
          </h2>
          <div className="card divide-y divide-border overflow-hidden" data-testid="activity-list">
            {changes.slice(0, 30).map((a) => (
              <ActivityRow key={a.id} item={a} />
            ))}
          </div>
        </section>
      )}

      {settings.data?.openrouterKeySet && <OldKey hint={settings.data.openrouterKeyHint} />}

      <NewTokenDialog open={creating} onClose={() => setCreating(false)} />
      <RevokeDialog token={revoking} onClose={() => setRevoking(null)} />
    </div>
  );
}

function ConnectionRow({ item: t, onRevoke }: { item: AccessToken; onRevoke: () => void }) {
  const app = t.kind === 'app';
  const Icon = app ? AppWindow : KeyRound;
  return (
    <div
      className="flex min-h-[72px] items-center gap-4 py-3 pr-2 pl-4"
      data-testid={app ? 'app-row' : 'token-row'}
    >
      <span className="flex w-6 flex-none justify-center text-text-muted">
        <Icon size={22} strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-body">{t.name}</p>
        <p className="text-caption text-text-muted">
          {connectedBy(t.kind)} · {scopeLabel(t.scope)} · {usedLine(t)}
        </p>
      </div>
      <button
        type="button"
        className="btn btn-sm btn-text !text-danger"
        onClick={onRevoke}
        aria-label={`${app ? 'Disconnect' : 'Revoke'} ${t.name}`}
      >
        {app ? 'Disconnect' : 'Revoke'}
      </button>
    </div>
  );
}

function usedLine(t: AccessToken): string {
  if (!t.lastUsedAt) return 'not used yet';
  const by = t.kind !== 'app' && t.lastClient ? ` by ${t.lastClient}` : '';
  return `used ${ago(t.lastUsedAt)}${by}`;
}

function ActivityRow({ item: a }: { item: TokenActivityItem }) {
  const body = (
    <>
      <p className="text-body">{a.summary}</p>
      <p className="text-caption text-text-muted">
        {[a.bookTitle, a.client ?? a.tokenName, ago(a.createdAt)].filter(Boolean).join(' · ')}
      </p>
    </>
  );
  return a.bookId && a.bookTitle ? (
    <Link
      to="/books/$bookId"
      params={{ bookId: a.bookId }}
      className="block px-4 py-3 hover:bg-surface-2"
      data-testid="activity-row"
    >
      {body}
    </Link>
  ) : (
    <div className="px-4 py-3" data-testid="activity-row">
      {body}
    </div>
  );
}

/** An address or token, with Copy, and Share where the browser has it (phones, mostly). */
function Code({ code, label }: { code: string; label: string }) {
  const say = useSnack();
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard over plain http: select it instead.
      if (ref.current) window.getSelection()?.selectAllChildren(ref.current);
      say('Selected. Press Ctrl+C to copy.');
    }
  };
  return (
    <div className="flex items-start gap-1 rounded-[12px] bg-surface-2 py-1 pr-1 pl-4">
      <code ref={ref} className="min-w-0 flex-1 py-2.5 font-mono text-[14px] leading-6 break-all">
        {code}
      </code>
      {'share' in navigator && (
        <button
          type="button"
          className="iconbtn flex-none"
          onClick={() => void navigator.share({ text: code }).catch(() => {})}
          aria-label={`Share ${label}`}
        >
          <Share2 size={20} />
        </button>
      )}
      <button
        type="button"
        className="iconbtn flex-none"
        onClick={() => void copy()}
        aria-label={copied ? 'Copied' : `Copy ${label}`}
      >
        {copied ? <Check size={20} className="text-primary" /> : <Copy size={20} />}
      </button>
    </div>
  );
}

/** Read and write, or read only. */
export function ScopeChoice({
  scopes,
  value,
  onChange,
}: {
  scopes: TokenScope[];
  value: TokenScope;
  onChange: (s: TokenScope) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-caption text-text-muted">What it can do</legend>
      {scopes.map((s) => (
        <label key={s} className="flex min-h-14 cursor-pointer items-start gap-3 py-2">
          <input
            type="radio"
            name="scope"
            className="mt-1 h-5 w-5 flex-none accent-[var(--color-primary)]"
            checked={value === s}
            onChange={() => onChange(s)}
          />
          <span>
            <span className="block text-body">{scopeLabel(s)}</span>
            <span className="block text-caption text-text-muted">{scopeDetail(s)}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function NewTokenDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<TokenScope>('write');
  const [err, setErr] = useState<string | null>(null);
  const [made, setMade] = useState<CreateAccessTokenResponse | null>(null);
  const create = useMutation({
    mutationFn: () => api.createAccessToken({ name: name.trim(), scope }),
    onSuccess: (r) => {
      setMade(r);
      void qc.invalidateQueries({ queryKey: qk.tokens });
    },
    onError: (e) => setErr(errorMessage(e)),
  });
  const close = () => {
    onClose();
    setName('');
    setScope('write');
    setErr(null);
    setMade(null);
  };
  const submit = () => {
    if (!name.trim()) return setErr('Give the token a name.');
    setErr(null);
    create.mutate();
  };

  if (made)
    return (
      <Dialog
        open={open}
        onClose={close}
        title={`“${made.item.name}” is ready`}
        width={600}
        footer={
          <>
            <span className="flex-1" />
            <button type="button" className="btn btn-primary" onClick={close}>
              Done
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-body">Copy the token now. Carrel can’t show it again.</p>
          <div data-testid="token-secret">
            <Code code={made.token} label="the token" />
          </div>
          <p className="text-caption text-text-muted">
            Use it as a bearer token with the MCP address.
          </p>
        </div>
      </Dialog>
    );

  return (
    <Dialog
      open={open}
      onClose={close}
      title="New access token"
      width={520}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={submit}
            disabled={create.isPending}
            data-testid="token-create"
          >
            {create.isPending && <Spinner className="!h-4 !w-4" label="Making the token" />} Make
            token
          </button>
        </>
      }
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="field">
          <label htmlFor="token-name">Name</label>
          <input
            id="token-name"
            className="input"
            placeholder="Script on my laptop"
            value={name}
            maxLength={100}
            autoComplete="off"
            onChange={(e) => (setName(e.target.value), setErr(null))}
            aria-invalid={!!err}
            data-autofocus
            data-testid="token-name"
          />
          {err && <p className="err">{err}</p>}
        </div>
        <ScopeChoice scopes={['write', 'read']} value={scope} onChange={setScope} />
      </form>
    </Dialog>
  );
}

function RevokeDialog({ token, onClose }: { token: AccessToken | null; onClose: () => void }) {
  const qc = useQueryClient();
  const say = useSnack();
  const app = token?.kind === 'app';
  const revoke = useMutation({
    mutationFn: (t: AccessToken) => api.revokeAccessToken(t.id),
    onSuccess: (_r, t) => {
      onClose();
      void qc.invalidateQueries({ queryKey: qk.tokens });
      say(t.kind === 'app' ? `Disconnected ${t.name}.` : `Revoked “${t.name}”.`);
    },
    onError: (e) => say(errorMessage(e)),
  });
  return (
    <Dialog
      open={!!token}
      onClose={onClose}
      title={app ? `Disconnect ${token.name}?` : `Revoke “${token?.name ?? ''}”?`}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus>
            Keep it
          </button>
          <button
            type="button"
            className="btn btn-danger-outline"
            onClick={() => token && revoke.mutate(token)}
            disabled={revoke.isPending}
            data-testid="token-revoke"
          >
            {app ? 'Disconnect' : 'Revoke'}
          </button>
        </>
      }
    >
      <p className="text-body">
        {app ? 'It loses' : 'Agents using it lose'} access right away. The cards and notes they made
        stay.
      </p>
    </Dialog>
  );
}

/** A key saved for the narration Carrel used to do itself. Nothing uses it; let the owner remove it. */
function OldKey({ hint }: { hint?: string }) {
  const qc = useQueryClient();
  const say = useSnack();
  const remove = useMutation({
    mutationFn: () => api.deleteAiKey(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.settings });
      say('Key removed.');
    },
    onError: (e) => say(errorMessage(e)),
  });
  return (
    <section aria-labelledby="old-h">
      <h2 id="old-h" className="group-label">
        Saved OpenRouter key
      </h2>
      <div className="card flex min-h-[72px] items-center gap-4 py-3 pr-2 pl-4">
        <div className="min-w-0 flex-1">
          <p className="truncate text-body">{hint ?? 'Saved'}</p>
          <p className="text-caption text-text-muted">
            From when Carrel made audiobooks itself. Nothing uses it now.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm btn-text !text-danger"
          onClick={() => remove.mutate()}
          disabled={remove.isPending}
          data-testid="old-key-remove"
        >
          Remove
        </button>
      </div>
    </section>
  );
}
