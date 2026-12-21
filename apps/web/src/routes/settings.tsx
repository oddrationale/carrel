import { useEffect, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronRight,
  FolderOpen,
  LogOut,
  Server,
  Share2,
  Sparkles,
  Palette,
  Layers,
  KeyRound,
  Trash2,
  DatabaseBackup,
} from 'lucide-react';
import type { NewCardsPerDay, Settings, Theme } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { applyTheme } from '../lib/theme';
import { Segmented, Switch, PageLoading } from '../components/ui';
import { useSnack } from '../components/Snackbar';
import { audio } from '../audio/engine';
import { plural } from '../lib/format';
import { spendingLine } from '../lib/money';
import { backupLine } from './backups';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="group-label">{title}</h2>
      <div className="card divide-y divide-border overflow-hidden">{children}</div>
    </section>
  );
}

function Row({
  icon,
  title,
  sub,
  children,
  id,
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  sub?: React.ReactNode;
  children?: React.ReactNode;
  id?: string;
}) {
  return (
    <div className="flex min-h-[72px] flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 sm:flex-nowrap">
      {icon && <span className="flex w-6 flex-none justify-center text-text-muted">{icon}</span>}
      <div className="min-w-0 flex-1">
        <p className="text-body" id={id}>
          {title}
        </p>
        {sub && <div className="text-caption text-text-muted">{sub}</div>}
      </div>
      {children}
    </div>
  );
}

export function SettingsPage() {
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings });
  const status = useQuery({ queryKey: qk.status, queryFn: api.status });
  const me = useQuery({ queryKey: qk.me, queryFn: api.me });
  const sources = useQuery({ queryKey: qk.sources, queryFn: api.sources });
  const needs = useQuery({ queryKey: qk.needs, queryFn: api.needsALook });
  const spending = useQuery({ queryKey: qk.spending, queryFn: api.spending });
  const home = useQuery({ queryKey: qk.home, queryFn: api.libraryHome });
  const backups = useQuery({ queryKey: qk.backups, queryFn: api.backups });
  const qc = useQueryClient();
  const say = useSnack();
  const navigate = useNavigate();

  const patch = useMutation({
    mutationFn: (
      p: Partial<Pick<Settings, 'librarianName' | 'newCardsPerDay' | 'theme' | 'aiEnabled'>>,
    ) => api.updateSettings(p),
    onMutate: async (p) => {
      await qc.cancelQueries({ queryKey: qk.settings });
      const prev = qc.getQueryData<Settings>(qk.settings);
      if (prev) qc.setQueryData(qk.settings, { ...prev, ...p });
      return { prev };
    },
    onError: (e, _p, ctx) => {
      if (ctx?.prev) qc.setQueryData(qk.settings, ctx.prev);
      say(errorMessage(e));
    },
    onSuccess: (s, p) => {
      qc.setQueryData(qk.settings, s);
      if (p.newCardsPerDay) void qc.invalidateQueries({ queryKey: ['study'] });
    },
  });

  const logout = useMutation({
    mutationFn: () => api.logout(),
    onSettled: async () => {
      audio.close();
      qc.clear();
      await navigate({ to: '/login', search: { redirect: undefined } });
    },
  });

  if (settings.isPending) return <PageLoading />;
  const s = settings.data;
  if (!s) return null;
  const needCount = needs.data?.items.length ?? 0;
  const folderCount = sources.data?.length ?? 0;
  const trashCount = home.data?.trashCount ?? 0;

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-2">
      <h1 className="text-display">Settings</h1>

      <Section title="Home server">
        <Row
          icon={<Server size={22} strokeWidth={1.75} />}
          title={status.data?.serverName || 'Your Carrel server'}
          sub={
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full bg-[#2f9e6f]" aria-hidden />{' '}
              Connected · {location.host}
              {status.data?.version ? ` · version ${status.data.version}` : ''}
            </span>
          }
        />
      </Section>

      <Section title="Library">
        <Link
          to="/settings/sources"
          className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
          data-testid="sources-row"
        >
          <span className="flex w-6 flex-none justify-center text-text-muted">
            <FolderOpen size={22} strokeWidth={1.75} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body">Sources</span>
            <span className="block text-caption text-text-muted">
              {plural(folderCount, 'watched folder')}
            </span>
          </span>
          {needCount > 0 && (
            <span className="tag tag-warn">
              {needCount} need{needCount === 1 ? 's' : ''} a look
            </span>
          )}
          <ChevronRight size={20} className="text-text-muted" />
        </Link>
        <Link
          to="/settings/trash"
          className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
          data-testid="trash-row"
        >
          <span className="flex w-6 flex-none justify-center text-text-muted">
            <Trash2 size={22} strokeWidth={1.75} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body">Trash</span>
            <span className="block text-caption text-text-muted">
              {trashCount ? plural(trashCount, 'book') : 'Empty'}
            </span>
          </span>
          <ChevronRight size={20} className="text-text-muted" />
        </Link>
        <Link
          to="/settings/backups"
          className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
          data-testid="backups-row"
        >
          <span className="flex w-6 flex-none justify-center text-text-muted">
            <DatabaseBackup size={22} strokeWidth={1.75} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body">Backups</span>
            <span className="block text-caption text-text-muted" data-testid="backup-line">
              {backupLine(backups.data)}
            </span>
          </span>
          <ChevronRight size={20} className="text-text-muted" />
        </Link>
      </Section>

      <Section title="Study">
        <Row
          icon={<Layers size={22} strokeWidth={1.75} />}
          title="New cards a day"
          sub="Reviews of cards you’ve seen are never capped."
          id="ncpd"
        >
          <Segmented<NewCardsPerDay>
            label="New cards a day"
            className="w-full sm:w-[220px]"
            value={s.newCardsPerDay}
            onChange={(v) => patch.mutate({ newCardsPerDay: v })}
            options={[
              { value: 10, label: '10' },
              { value: 20, label: '20' },
              { value: 30, label: '30' },
            ]}
          />
        </Row>
        <div className="flex min-h-[72px] items-center gap-4 px-4 py-3" aria-disabled="true">
          <span className="flex w-6 flex-none justify-center text-text-muted opacity-60">
            <Share2 size={22} strokeWidth={1.75} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-body text-text-muted">Export to Anki</p>
            <p className="text-caption text-text-muted">Save cards as an .apkg file</p>
          </div>
          <span className="tag">Coming soon</span>
        </div>
      </Section>

      <Section title="Librarian">
        <Row
          icon={<Sparkles size={22} strokeWidth={1.75} />}
          title="AI features"
          sub={
            <span id="ai-cap">
              {!s.openrouterKeySet
                ? 'Add an OpenRouter key in Providers and spending to turn this on.'
                : s.aiEnabled
                  ? 'You approve audiobook costs first. Chats and AI-made cards use your monthly budget.'
                  : (spending.data?.running.length ?? 0) > 0
                    ? 'Nothing new is sent to an AI service. The audiobook already being made carries on; you can stop it from the book.'
                    : 'Nothing is sent to an AI service.'}
            </span>
          }
        >
          <Switch
            checked={s.aiEnabled}
            disabled={!s.openrouterKeySet}
            label="AI features"
            describedBy="ai-cap"
            onChange={(v) =>
              patch.mutate(
                { aiEnabled: v },
                { onSuccess: () => say(v ? 'AI features are on.' : 'AI features are off.') },
              )
            }
          />
        </Row>
        <LibrarianName
          name={s.librarianName}
          onSave={(n) =>
            patch.mutate(
              { librarianName: n },
              {
                onSuccess: () => say(`Your librarian is now called ${n}.`),
              },
            )
          }
        />
        <Link
          to="/settings/providers"
          className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
          data-testid="providers-row"
        >
          <span className="flex w-6 flex-none justify-center text-text-muted">
            <KeyRound size={22} strokeWidth={1.75} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body">Providers and spending</span>
            <span className="block text-caption text-text-muted" data-testid="spending-line">
              {!s.openrouterKeySet
                ? 'Add an OpenRouter key to use AI features'
                : spending.data
                  ? spendingLine(spending.data.monthUsd, spending.data.limitUsd)
                  : '\u00a0'}
            </span>
          </span>
          <ChevronRight size={20} className="text-text-muted" />
        </Link>
      </Section>

      <Section title="App">
        <Row
          icon={<Palette size={22} strokeWidth={1.75} />}
          title="Appearance"
          sub={s.theme === 'system' ? 'Follows your device' : undefined}
        >
          <Segmented<Theme>
            label="Appearance"
            className="w-full sm:w-[280px]"
            value={s.theme}
            onChange={(v) => {
              applyTheme(v);
              patch.mutate({ theme: v });
            }}
            options={[
              { value: 'system', label: 'System' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </Row>
      </Section>

      <Section title="Account">
        <Row title={me.data?.user.name ?? 'Owner'} sub={me.data?.user.email}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => logout.mutate()}
            disabled={logout.isPending}
          >
            <LogOut size={18} /> Sign out
          </button>
        </Row>
      </Section>

      <p className="pt-8 pb-4 text-center text-caption text-text-muted">
        Carrel 0.1 · open source, MIT licence
      </p>
    </div>
  );
}

function LibrarianName({ name, onSave }: { name: string; onSave: (n: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setValue(name), [name]);
  const save = (n: string) => {
    const v = n.trim();
    if (!v) return setErr('Give your librarian a name.');
    if (v.length > 60) return setErr('Keep it under 60 characters.');
    setErr(null);
    setEditing(false);
    if (v !== name) onSave(v);
  };
  if (!editing) {
    return (
      <button
        type="button"
        className="flex min-h-[72px] w-full items-center gap-4 px-4 py-3 text-left hover:bg-surface-2"
        onClick={() => setEditing(true)}
        data-testid="librarian-row"
      >
        <span className="w-6 flex-none" />
        <span className="min-w-0 flex-1 text-body">Librarian’s name</span>
        <span className="text-caption text-text-muted" data-testid="librarian-name">
          {name}
        </span>
        <ChevronRight size={20} className="text-text-muted" />
      </button>
    );
  }
  return (
    <form
      className="flex flex-col gap-3 px-4 py-4 sm:pl-14"
      onSubmit={(e) => {
        e.preventDefault();
        save(value);
      }}
    >
      <div className="field">
        <label htmlFor="lib-name">Librarian’s name</label>
        <input
          id="lib-name"
          className="input max-w-[360px]"
          value={value}
          maxLength={60}
          autoFocus
          onChange={(e) => (setValue(e.target.value), setErr(null))}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setValue(name);
              setEditing(false);
            }
          }}
          aria-invalid={!!err}
          aria-describedby="lib-name-hint"
          data-testid="librarian-input"
        />
        {err ? (
          <p className="err">{err}</p>
        ) : (
          <p className="text-caption text-text-muted" id="lib-name-hint">
            What the librarian is called when AI features are on.
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className="btn btn-sm btn-primary" data-testid="librarian-save">
          Save
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => (setValue(name), setEditing(false), setErr(null))}
        >
          Cancel
        </button>
        {name !== 'Carrel' && (
          <button type="button" className="btn btn-sm btn-text" onClick={() => save('Carrel')}>
            Use “Carrel”
          </button>
        )}
      </div>
    </form>
  );
}
