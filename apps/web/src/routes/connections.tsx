import { useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, Copy, Download, KeyRound, Plus } from 'lucide-react';
import {
  agentSetups,
  scopeLabel,
  type AccessToken,
  type AgentId,
  type CreateAccessTokenResponse,
  type TokenActivityItem,
  type TokenScope,
} from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { Dialog } from '../components/Dialog';
import { useSnack } from '../components/Snackbar';
import { PageLoading, Segmented, Spinner } from '../components/ui';
import { ago, plural } from '../lib/format';

const NBSP = ' ';

/** One line for Settings: "2 access tokens · used 3 hours ago". */
export function connectionsLine(tokens: AccessToken[] | undefined): string {
  if (!tokens) return NBSP;
  if (!tokens.length) return 'Use your library from Claude Code or Codex';
  const last = tokens
    .map((t) => t.lastUsedAt)
    .filter((t): t is string => !!t)
    .sort()
    .at(-1);
  return `${plural(tokens.length, 'access token')} · ${last ? `used ${ago(last)}` : 'not used yet'}`;
}

/** Settings → Connections: the MCP address, access tokens, what agents changed, and the skills. */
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
  const { mcpUrl, skills } = info.data;
  const items = tokens.data.items;

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-2">
      <div className="-mx-2 -mt-2 flex items-center lg:-mt-4">
        <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
          <ChevronLeft size={24} />
        </Link>
      </div>
      <h1 className="text-display">Connections</h1>
      <p className="max-w-[60ch] text-body text-text-muted">
        Connect an AI agent you already use, such as Claude Code or Codex. It can look things up in
        your library, make flashcards and write notes. The agent runs on your own account with its
        maker; Carrel itself never calls an AI service.
      </p>

      <section aria-labelledby="tok-h">
        <h2 id="tok-h" className="group-label">
          Access tokens
        </h2>
        <div className="card divide-y divide-border overflow-hidden" data-testid="token-list">
          {items.length === 0 && (
            <p className="px-4 py-5 text-caption text-text-muted">
              An agent signs in with an access token. Make one for each agent, so you can revoke it
              on its own.
            </p>
          )}
          {items.map((t) => (
            <div
              key={t.id}
              className="flex min-h-[72px] items-center gap-4 py-3 pr-2 pl-4"
              data-testid="token-row"
            >
              <span className="flex w-6 flex-none justify-center text-text-muted">
                <KeyRound size={22} strokeWidth={1.75} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-body">{t.name}</p>
                <p className="text-caption text-text-muted">
                  {scopeLabel(t.scope)} · {usedLine(t)}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-text !text-danger"
                onClick={() => setRevoking(t)}
                aria-label={`Revoke ${t.name}`}
              >
                Revoke
              </button>
            </div>
          ))}
        </div>
        <div className="mt-4">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setCreating(true)}
            data-testid="token-new"
          >
            <Plus size={18} /> New access token
          </button>
        </div>
      </section>

      <section aria-labelledby="set-h">
        <h2 id="set-h" className="group-label">
          Set up an agent
        </h2>
        <div className="card flex flex-col gap-5 px-4 py-4">
          <Setup mcpUrl={mcpUrl} />
          <div className="flex flex-col gap-2">
            <p className="text-caption text-text-muted">
              Any other agent that speaks MCP over HTTP: use this address, with the token as a
              bearer token.
            </p>
            <Code code={mcpUrl} label="the MCP address" />
          </div>
        </div>
      </section>

      <section aria-labelledby="sk-h">
        <h2 id="sk-h" className="group-label">
          Skills
        </h2>
        <div className="card divide-y divide-border overflow-hidden">
          {skills.map((s) => (
            <div key={s.name} className="px-4 py-3" data-testid="skill-row">
              <p className="text-body">{s.name}</p>
              <p className="text-caption text-text-muted">{s.description}</p>
            </div>
          ))}
        </div>
        <p className="px-1 pt-3 text-caption text-text-muted">
          Skills are instructions for doing a job well. Connected agents get them from this server.
          To keep your own copy, unzip the download into <code>~/.claude/skills</code> for Claude
          Code or <code>~/.agents/skills</code> for Codex.
        </p>
        <div className="mt-3">
          <a className="btn btn-sm" href={api.skillsUrl()} download data-testid="skills-download">
            <Download size={18} /> Download skills
          </a>
        </div>
      </section>

      <section aria-labelledby="act-h">
        <h2 id="act-h" className="group-label">
          Recent changes
        </h2>
        <div className="card divide-y divide-border overflow-hidden" data-testid="activity-list">
          {activity.data?.items.length ? (
            activity.data.items.slice(0, 30).map((a) => <ActivityRow key={a.id} item={a} />)
          ) : (
            <p className="px-4 py-5 text-caption text-text-muted">
              {activity.isError
                ? errorMessage(activity.error)
                : 'What agents add or change shows here for 90 days.'}
            </p>
          )}
        </div>
      </section>

      {settings.data?.openrouterKeySet && <OldKey hint={settings.data.openrouterKeyHint} />}

      <NewTokenDialog open={creating} mcpUrl={mcpUrl} onClose={() => setCreating(false)} />
      <RevokeDialog token={revoking} onClose={() => setRevoking(null)} />
    </div>
  );
}

function usedLine(t: AccessToken): string {
  if (!t.lastUsedAt) return 'not used yet';
  return `used ${ago(t.lastUsedAt)}${t.lastClient ? ` by ${t.lastClient}` : ''}`;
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

/** A command or address with a Copy button. */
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

function Setup({ mcpUrl, token }: { mcpUrl: string; token?: string }) {
  const [agent, setAgent] = useState<AgentId>('claude');
  const setups = agentSetups(mcpUrl, token);
  const setup = setups.find((s) => s.id === agent)!;
  return (
    <div className="flex flex-col gap-3">
      <Segmented<AgentId>
        label="Agent"
        className="w-full sm:w-[280px]"
        value={agent}
        onChange={setAgent}
        options={setups.map((s) => ({ value: s.id, label: s.name }))}
      />
      {setup.steps.map((s) => (
        <div key={s.text} className="flex flex-col gap-2">
          <p className="text-caption text-text-muted">{s.text}</p>
          {s.code && <Code code={s.code} label="the command" />}
        </div>
      ))}
    </div>
  );
}

const SCOPES: { value: TokenScope; label: string; detail: string }[] = [
  {
    value: 'write',
    label: scopeLabel('write'),
    detail:
      'Also add flashcards, notes, shelves and audio. It can’t delete books, change settings or make tokens.',
  },
  {
    value: 'read',
    label: scopeLabel('read'),
    detail: 'Look things up in your books, notes, shelves and cards.',
  },
];

function NewTokenDialog({
  open,
  mcpUrl,
  onClose,
}: {
  open: boolean;
  mcpUrl: string;
  onClose: () => void;
}) {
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
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <p className="text-body">
              Copy the token now. Carrel keeps only a fingerprint of it and can’t show it again.
            </p>
            <div data-testid="token-secret">
              <Code code={made.token} label="the token" />
            </div>
          </div>
          <Setup mcpUrl={mcpUrl} token={made.token} />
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
            placeholder="Claude Code on my laptop"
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
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-caption text-text-muted">What it can do</legend>
          {SCOPES.map((s) => (
            <label key={s.value} className="flex min-h-14 cursor-pointer items-start gap-3 py-2">
              <input
                type="radio"
                name="scope"
                className="mt-1 h-5 w-5 flex-none accent-[var(--color-primary)]"
                checked={scope === s.value}
                onChange={() => setScope(s.value)}
              />
              <span>
                <span className="block text-body">{s.label}</span>
                <span className="block text-caption text-text-muted">{s.detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </form>
    </Dialog>
  );
}

function RevokeDialog({ token, onClose }: { token: AccessToken | null; onClose: () => void }) {
  const qc = useQueryClient();
  const say = useSnack();
  const revoke = useMutation({
    mutationFn: (t: AccessToken) => api.revokeAccessToken(t.id),
    onSuccess: (_r, t) => {
      onClose();
      void qc.invalidateQueries({ queryKey: qk.tokens });
      say(`Revoked “${t.name}”.`);
    },
    onError: (e) => say(errorMessage(e)),
  });
  return (
    <Dialog
      open={!!token}
      onClose={onClose}
      title={`Revoke “${token?.name ?? ''}”?`}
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
            Revoke
          </button>
        </>
      }
    >
      <p className="text-body">
        Agents using it lose access right away. The cards and notes they made stay.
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
