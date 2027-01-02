import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { askNote, SKIP_CHOICES } from '@carrel/client';
import {
  ChevronRight,
  Clock,
  KeyRound,
  LogOut,
  Server,
  Smartphone,
  Palette,
  Layers,
  Plug,
  Trash2,
  DatabaseBackup,
  BookUp,
  Users,
  ExternalLink,
  Flag,
  Inbox,
  Sparkles,
  Shield,
} from 'lucide-react';
import {
  otherTimeZone,
  PRIVACY_URL,
  REPORT_WORDS,
  scopeLabel,
  timeZoneLabel,
  type NewCardsPerDay,
  type Settings,
  type Theme,
  type TokenScope,
} from '@carrel/shared';
import { ABOUT } from '../lib/about';
import { useOwnAgent } from '../lib/ask';
import { api, errorMessage, qk } from '../lib/api';
import { useRunsServer } from '../lib/me';
import { applyTheme } from '../lib/theme';
import { meQuery } from '../lib/places';
import { useLeave } from '../lib/use-leave';
import { Segmented, PageLoading } from '../components/ui';
import { AttentionRow } from '../components/AttentionRow';
import { useSnack } from '../components/Snackbar';
import { Forward, Replay } from '../components/icons';
import { useSkip } from '../audio/skips';
import { usePref } from '../lib/prefs';
import { InstallDialog, canInstall } from '../components/InstallHint';
import { plural } from '../lib/format';
import { backupLine } from './backups';
import { connectionsLine } from './connections';
import { devicesLine } from './devices';
import { peopleLine } from './people';
import { reportsLine } from './reports';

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

/** Whose midnight starts the study day, and a way to change it where this device's clock differs. */
function TimeZoneRow({ zone, onChange }: { zone: string; onChange: (zone: string) => void }) {
  const here = useMemo(() => otherTimeZone(zone), [zone]);
  return (
    <Row
      icon={<Clock size={22} strokeWidth={1.75} />}
      title="Time zone"
      sub={
        <>
          {timeZoneLabel(zone)}
          {here && ` · This device: ${timeZoneLabel(here)}`}
        </>
      }
    >
      {here && (
        <button
          type="button"
          className="btn btn-sm w-full sm:w-auto"
          onClick={() => onChange(here)}
        >
          Use device time zone
        </button>
      )}
    </Row>
  );
}

/** How far the player's skip buttons jump, in this browser. */
function SkipRow({ which, title }: { which: 'skipBack' | 'skipForward'; title: string }) {
  const [, choose] = usePref(which, 30);
  const seconds = useSkip(which);
  const Icon = which === 'skipBack' ? Replay : Forward;
  return (
    <Row icon={<Icon seconds={seconds} size={22} />} title={title}>
      <Segmented
        label={title}
        className="w-full sm:w-[320px]"
        value={String(seconds)}
        onChange={(v) => choose(Number(v))}
        options={SKIP_CHOICES.map((s) => ({ value: String(s), label: `${s} s` }))}
      />
    </Row>
  );
}

/** Turning Ask Carrel on and off, for people with access. */
function AiSection() {
  const admin = useRunsServer() === true;
  const qc = useQueryClient();
  const say = useSnack();
  const agent = useOwnAgent();
  const set = useMutation({
    mutationFn: api.setOwnAgent,
    onError: (e) => say(errorMessage(e)),
    // (When it fails, it can be off now.)
    onSettled: () =>
      Promise.all([qk.ownAgent, qk.tokens].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
  if (!agent?.available) return null;
  return (
    <Section title="AI">
      <Row icon={<Sparkles size={22} strokeWidth={1.75} />} title="Ask Carrel" sub={askNote(admin)}>
        <Segmented<'off' | TokenScope>
          label="Ask Carrel"
          className="w-full flex-none sm:w-[320px]"
          value={set.isPending ? set.variables : agent.on ? (agent.scope ?? 'read') : 'off'}
          onChange={(v) => !set.isPending && set.mutate(v)}
          options={[
            { value: 'off', label: 'Off' },
            { value: 'read', label: scopeLabel('read') },
            { value: 'write', label: scopeLabel('write') },
          ]}
        />
      </Row>
    </Section>
  );
}

export function SettingsPage() {
  const [installing, setInstalling] = useState(false);
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings });
  const status = useQuery({ queryKey: qk.status, queryFn: api.status });
  const me = useQuery(meQuery);
  // (Sources, backups and people are for whoever runs the server.)
  const runs = useRunsServer();
  const sources = useQuery({ queryKey: qk.sources, queryFn: api.sources, enabled: runs === true });
  const people = useQuery({ queryKey: qk.people, queryFn: api.people, enabled: runs === true });
  const reports = useQuery({
    queryKey: qk.reports,
    queryFn: api.problemReports,
    enabled: runs === true,
  });
  const tokens = useQuery({ queryKey: qk.tokens, queryFn: api.accessTokens });
  const devices = useQuery({ queryKey: qk.devices, queryFn: api.devices });
  const home = useQuery({ queryKey: qk.home, queryFn: api.libraryHome });
  const backups = useQuery({ queryKey: qk.backups, queryFn: api.backups, enabled: runs === true });
  const qc = useQueryClient();
  const say = useSnack();

  const patch = useMutation({
    mutationFn: (p: Partial<Pick<Settings, 'newCardsPerDay' | 'theme' | 'timeZone'>>) =>
      api.updateSettings(p),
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
      if (p.newCardsPerDay || p.timeZone) void qc.invalidateQueries({ queryKey: ['study'] });
    },
  });

  const logout = useMutation({
    mutationFn: () => api.logout(),
    onSettled: useLeave(),
  });

  if (settings.isPending) return <PageLoading />;
  const s = settings.data;
  if (!s) return null;
  const folderCount = sources.data?.length ?? 0;
  const trashCount = home.data?.trashCount ?? 0;

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-2">
      <h1 className="text-display">Settings</h1>

      <Section title="Server">
        <Row
          icon={<Server size={22} strokeWidth={1.75} />}
          title={status.data?.serverName || 'Carrel'}
          sub={
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full bg-[#2f9e6f]" aria-hidden />{' '}
              Connected · {location.host}
              {runs && status.data?.version ? ` · version ${status.data.version}` : ''}
            </span>
          }
        />
        {runs && (
          <Link
            to="/settings/people"
            className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
            data-testid="people-row"
          >
            <span className="flex w-6 flex-none justify-center text-text-muted">
              <Users size={22} strokeWidth={1.75} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-body">People</span>
              <span className="block text-caption text-text-muted">{peopleLine(people.data)}</span>
            </span>
            <ChevronRight size={20} className="text-text-muted" />
          </Link>
        )}
        {runs && (
          <Link
            to="/settings/reports"
            className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
            data-testid="reports-row"
          >
            <span className="flex w-6 flex-none justify-center text-text-muted">
              <Inbox size={22} strokeWidth={1.75} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-body">Problem reports</span>
              <span className="block text-caption text-text-muted">
                {reportsLine(reports.data)}
              </span>
            </span>
            <ChevronRight size={20} className="text-text-muted" />
          </Link>
        )}
      </Section>

      <Section title="Library">
        <AttentionRow />
        <Link
          to="/settings/sources"
          className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
          data-testid="sources-row"
        >
          <span className="flex w-6 flex-none justify-center text-text-muted">
            <BookUp size={22} strokeWidth={1.75} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body">Upload books</span>
            <span className="block text-caption text-text-muted">
              From this device{folderCount > 0 && ` · ${plural(folderCount, 'watched folder')}`}
            </span>
          </span>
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
        {runs && (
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
        )}
      </Section>

      <Section title="Study">
        <Row icon={<Layers size={22} strokeWidth={1.75} />} title="New cards per day" id="ncpd">
          <Segmented<NewCardsPerDay>
            label="New cards per day"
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
        {s.timeZone && (
          <TimeZoneRow zone={s.timeZone} onChange={(timeZone) => patch.mutate({ timeZone })} />
        )}
      </Section>

      <Section title="Agents">
        <Link
          to="/settings/connections"
          className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
          data-testid="connections-row"
        >
          <span className="flex w-6 flex-none justify-center text-text-muted">
            <Plug size={22} strokeWidth={1.75} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body">Connections</span>
            <span className="block text-caption text-text-muted">
              {connectionsLine(tokens.data?.items)}
            </span>
          </span>
          <ChevronRight size={20} className="text-text-muted" />
        </Link>
      </Section>

      <AiSection />

      <Section title="App">
        <Row icon={<Palette size={22} strokeWidth={1.75} />} title="Appearance">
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
        <SkipRow which="skipBack" title="Skip back" />
        <SkipRow which="skipForward" title="Skip forward" />
        {canInstall && (
          <Row icon={<Smartphone size={22} strokeWidth={1.75} />} title="Add to Home Screen">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setInstalling(true)}
              aria-haspopup="dialog"
            >
              Show how
            </button>
            <InstallDialog open={installing} onClose={() => setInstalling(false)} />
          </Row>
        )}
        <Link
          to="/settings/report"
          className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
          data-testid="report-row"
        >
          <span className="flex w-6 flex-none justify-center text-text-muted">
            <Flag size={22} strokeWidth={1.75} />
          </span>
          <span className="min-w-0 flex-1 text-body">{REPORT_WORDS.title}</span>
          <ChevronRight size={20} className="text-text-muted" />
        </Link>
        <a
          href={PRIVACY_URL}
          target="_blank"
          rel="noreferrer"
          className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
        >
          <span className="flex w-6 flex-none justify-center text-text-muted">
            <Shield size={22} strokeWidth={1.75} />
          </span>
          <span className="min-w-0 flex-1 text-body">Privacy policy</span>
          <ExternalLink size={20} className="text-text-muted" />
        </a>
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
        <Link
          to="/settings/devices"
          className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
          data-testid="devices-link"
        >
          <span className="flex w-6 flex-none justify-center text-text-muted">
            <KeyRound size={22} strokeWidth={1.75} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body">Devices and password</span>
            <span className="block text-caption text-text-muted">
              {devicesLine(devices.data?.items)}
            </span>
          </span>
          <ChevronRight size={20} className="text-text-muted" />
        </Link>
      </Section>

      <p className="pt-8 pb-4 text-center text-caption text-text-muted">{ABOUT}</p>
    </div>
  );
}
