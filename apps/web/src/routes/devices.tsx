import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, CircleAlert, Monitor, Smartphone } from 'lucide-react';
import type { Device, SignInSettings } from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { Dialog } from '../components/Dialog';
import { EmailCodeField, usePendingEmail } from '../components/EmailCode';
import { DeviceCode } from '../components/OneTimeCode';
import { useSnack } from '../components/Snackbar';
import { PageLoading, Spinner } from '../components/ui';
import { ago, plural } from '../lib/format';
import { leftOut, namesOf } from './people';
import { meQuery } from '../lib/places';

/** One line for Settings: "Signed in on 3 devices". */
export const devicesLine = (devices: Device[] | undefined): string =>
  devices ? `Signed in on ${plural(devices.length, 'device')}` : ' ';

/** Settings → Devices and password: where you're signed in, signing out there, one's email, and passwords. */
export function DevicesPage() {
  const devices = useQuery({ queryKey: qk.devices, queryFn: api.devices });
  const signIn = useQuery({ queryKey: qk.signIn, queryFn: api.signInSettings });
  const [leaving, setLeaving] = useState<Device | 'others' | null>(null);
  const [changing, setChanging] = useState(false);

  if (devices.isPending) return <PageLoading />;
  if (!devices.data) return <p className="text-body text-danger">{errorMessage(devices.error)}</p>;
  const { items } = devices.data;

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-2">
      <div className="-mx-2 -mt-2 flex items-center lg:-mt-4">
        <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
          <ChevronLeft size={24} />
        </Link>
      </div>
      <h1 className="text-display">Devices and password</h1>

      <section aria-labelledby="dev-h">
        <h2 id="dev-h" className="group-label">
          Signed in
        </h2>
        <div className="card divide-y divide-border overflow-hidden" data-testid="device-list">
          {items.map((d) => (
            <DeviceRow key={d.id} device={d} onSignOut={() => setLeaving(d)} />
          ))}
          {items.length > 1 && (
            <div className="flex min-h-[72px] items-center gap-4 py-3 pr-3 pl-4">
              <p className="min-w-0 flex-1 text-caption text-text-muted">
                A device you don’t use for 90 days is signed out by itself.
              </p>
              <button
                type="button"
                className="btn btn-sm flex-none"
                onClick={() => setLeaving('others')}
                data-testid="sign-out-others"
              >
                Sign out the others
              </button>
            </div>
          )}
        </div>
      </section>

      <section aria-labelledby="another-h">
        <h2 id="another-h" className="group-label">
          Sign in another device
        </h2>
        <div className="card flex flex-col gap-3 px-4 py-4">
          <p className="text-body">
            Open Carrel there, choose “Use a one-time code”, and enter one that you make here.
          </p>
          <p className="text-caption text-text-muted">
            It’s at {location.origin}. On an iPhone, the icon on the home screen needs signing in of
            its own too.
          </p>
          <DeviceCode />
        </div>
      </section>

      {signIn.data && <EmailSection settings={signIn.data} />}

      <section aria-labelledby="pw-h">
        <h2 id="pw-h" className="group-label">
          Password
        </h2>
        <div className="card divide-y divide-border overflow-hidden">
          {(signIn.data?.passwords ?? true) && (
            <Line
              text="A new password signs out your other devices. AI agents stay connected, unless you disconnect them too."
              button="Change password"
              onClick={() => setChanging(true)}
              testid="change-password"
            />
          )}
          {signIn.data && <PasswordsLine settings={signIn.data} />}
        </div>
      </section>

      <SignOutDialog leaving={leaving} onClose={() => setLeaving(null)} />
      {changing && <PasswordDialog onClose={() => setChanging(false)} />}
    </div>
  );
}

/** Something to know, and a button. */
function Line({
  title,
  text,
  button,
  onClick,
  testid,
  busy,
}: {
  title?: string;
  text: string;
  button?: string;
  onClick?: () => void;
  testid?: string;
  busy?: boolean;
}) {
  return (
    <div className="flex min-h-[72px] flex-wrap items-center gap-x-4 gap-y-2 py-3 pr-3 pl-4">
      <div className="min-w-0 flex-[1_1_240px]">
        {title && <p className="text-body break-words">{title}</p>}
        <p className="text-caption text-text-muted">{text}</p>
      </div>
      {button && (
        <button
          type="button"
          className="btn btn-sm flex-none"
          onClick={onClick}
          disabled={busy}
          data-testid={testid}
        >
          {button}
        </button>
      )}
    </div>
  );
}

/** One's address, whether email from this server arrives there, and another one. Not there without email. */
function EmailSection({ settings: s }: { settings: SignInSettings }) {
  const [pending, setPending] = usePendingEmail('address');
  const [sending, setSending] = useState<'test' | 'change' | null>(null);
  if (!s.canSend && !s.problem) return null;
  return (
    <section aria-labelledby="em-h" data-testid="email-section">
      <h2 id="em-h" className="group-label">
        Email
      </h2>
      <div className="card divide-y divide-border overflow-hidden">
        {s.problem && (
          <p
            className="px-4 py-3 text-caption text-danger"
            role="alert"
            data-testid="email-problem"
          >
            {s.problem}
          </p>
        )}
        {s.canSend && (
          <>
            <Line
              title={s.email}
              text={
                s.emailConfirmed
                  ? 'You can sign in with a code sent to this address.'
                  : 'Send a test email and enter its code. Then you can sign in with a code instead of your password.'
              }
              button="Send a test email"
              onClick={() => setSending('test')}
              testid="test-email"
            />
            <Line
              text="A new address needs a code sent to it first. The old one is told about the change."
              button="Change address"
              onClick={() => setSending('change')}
              testid="change-email"
            />
          </>
        )}
      </div>
      {s.canSend && (sending || pending) && (
        <EmailDialog
          own={s.email}
          change={pending ? pending.email !== s.email.toLowerCase() : sending === 'change'}
          pending={pending}
          onPending={setPending}
          onClose={() => {
            setPending(null);
            setSending(null);
          }}
        />
      )}
    </section>
  );
}

function EmailDialog({
  own,
  change,
  pending,
  onPending,
  onClose,
}: {
  own: string;
  change: boolean;
  pending: ReturnType<typeof usePendingEmail>[0];
  onPending: ReturnType<typeof usePendingEmail>[1];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const say = useSnack();
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const failed = (e: unknown) => setError(errorMessage(e));
  const refresh = () =>
    Promise.all(
      [qk.signIn, qk.status, qk.me].map((queryKey) => qc.invalidateQueries({ queryKey })),
    );
  const send = useMutation({
    mutationFn: async () => {
      const email = (change ? address : own).trim().toLowerCase();
      const { request } = await api.sendConfirmation({ email });
      return { email, request, at: Date.now() };
    },
    onSuccess: onPending,
    onError: failed,
    // (Whether the last email could be sent.)
    onSettled: () => qc.invalidateQueries({ queryKey: qk.signIn }),
  });
  const confirm = useMutation({
    mutationFn: () => api.confirmEmail({ request: pending!.request, code }),
    onSuccess: () => {
      say(change ? 'Your address is changed.' : 'Email arrives. Your address is confirmed.');
      void refresh();
      onClose();
    },
    onError: failed,
  });
  const busy = send.isPending || confirm.isPending;
  const submit = () => {
    setError(null);
    if (pending) {
      if (code.replace(/\D/g, '').length === 6) confirm.mutate();
      else setError('Enter the 6 digits from the email.');
    } else if (change && !/^\S+@\S+\.\S+$/.test(address.trim())) {
      setError('Enter an email address, like you@example.com.');
    } else send.mutate();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={pending ? 'Check your email' : change ? 'Change your address' : 'Send a test email'}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="email-form"
            className="btn btn-primary"
            disabled={busy}
            data-testid="email-go"
          >
            {busy && <Spinner className="!h-4 !w-4" label="One moment" />}{' '}
            {pending ? 'Confirm' : change ? 'Send a code' : 'Send it'}
          </button>
        </>
      }
    >
      <form
        id="email-form"
        className="flex flex-col gap-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <p className="text-body break-words">
          {pending
            ? `Enter the code that was sent to ${pending.email}. It works for 15 minutes.`
            : change
              ? 'A code goes to the new address. Nothing changes until you enter it here.'
              : `An email with a code goes to ${own}. Enter the code here to show that it arrived.`}
        </p>
        {pending ? (
          <EmailCodeField value={code} onChange={setCode} error={error} />
        ) : (
          <>
            {change && (
              <div className="field">
                <label htmlFor="new-email">New address</label>
                <input
                  id="new-email"
                  className="input"
                  type="email"
                  autoComplete="email"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  data-autofocus
                />
              </div>
            )}
            {error && (
              <p className="text-caption text-danger" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </form>
    </Dialog>
  );
}

/** For whoever runs the server: passwords off, once signing in by email is known to work, and on again. */
function PasswordsLine({ settings: s }: { settings: SignInSettings }) {
  const qc = useQueryClient();
  const say = useSnack();
  const [asking, setAsking] = useState(false);
  const people = useQuery({ queryKey: qk.people, queryFn: api.people, enabled: asking });
  const without = leftOut(people.data?.people);
  const turn = useMutation({
    mutationFn: (on: boolean) =>
      on
        ? api.turnPasswords(true)
        : api.turnPasswords(
            false,
            without.map((p) => p.id),
          ),
    onSuccess: (_r, on) => {
      setAsking(false);
      say(on ? 'Passwords work again.' : 'Passwords are turned off.');
    },
    onError: (e) => {
      // (Someone more came to be without a confirmed address since this was opened.)
      void people.refetch();
      setAsking(false);
      say(errorMessage(e));
    },
    onSettled: () =>
      Promise.all([qk.signIn, qk.status].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
  if (s.passwordsOff) {
    const text = s.passwords
      ? 'Passwords are turned off, but this server can’t send email now. Until it can, they work.'
      : 'Passwords are turned off. Everyone signs in with a code by email.';
    return s.owner ? (
      <Line
        text={text}
        button="Turn them on"
        onClick={() => turn.mutate(true)}
        busy={turn.isPending}
        testid="passwords-on"
      />
    ) : (
      <Line text={text} />
    );
  }
  if (!s.owner || !s.canSend) return null;
  const first = !s.emailConfirmed
    ? 'You can turn passwords off for this server once a test email has arrived and you’ve signed in by email.'
    : !s.emailUsed
      ? 'You can turn passwords off for this server once you’ve signed in by email, here or on another device.'
      : null;
  if (first) return <Line text={first} />;
  return (
    <>
      <Line
        text="Signing in by email works, so this server can do without passwords."
        button="Turn passwords off"
        onClick={() => setAsking(true)}
        testid="passwords-off"
      />
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Turn passwords off?"
        footer={
          <>
            <span className="flex-1" />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setAsking(false)}
              data-autofocus
            >
              Keep them
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={() => turn.mutate(false)}
              disabled={turn.isPending || !people.data || people.isFetching}
              data-testid="passwords-off-yes"
            >
              {without.length ? 'Turn off anyway' : 'Turn off'}
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-body">
          <p>
            Everyone on this server then signs in with a code by email. Devices that are signed in
            stay signed in.
          </p>
          {people.isError && (
            <p className="text-danger" role="alert">
              {errorMessage(people.error)}
            </p>
          )}
          {without.length > 0 && (
            <div className="rounded-[12px] bg-surface-2 px-4 py-3" data-testid="left-out">
              <p className="flex items-start gap-2 text-warning">
                <CircleAlert size={18} className="mt-1 flex-none" />
                <span>
                  {namesOf(without)} {without.length === 1 ? 'hasn’t' : 'haven’t'} confirmed an
                  address, so {without.length === 1 ? 'they' : 'these people'} can’t sign in by
                  email.
                </span>
              </p>
              <p className="mt-2 text-caption text-text-muted">
                They can confirm it now, in Settings under Devices and password. Afterwards you can
                still make them a link in Settings, under People.
              </p>
            </div>
          )}
          <p>
            An Android app that hasn’t been updated yet only knows passwords. If it has to sign in,
            close it and open it again until it offers a code by email.
          </p>
          <p>
            If email ever stops working, turn passwords on again here, or on the server with the
            command <code className="font-mono text-caption">passwords-on</code>. The command{' '}
            <code className="font-mono text-caption">sign-in-link</code> makes a link that signs you
            in.
          </p>
        </div>
      </Dialog>
    </>
  );
}

/** Agents have their own connection, so a new password or signing out elsewhere leaves them. */
function AgentsToo({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center gap-3">
      <input
        type="checkbox"
        className="h-5 w-5 flex-none accent-[var(--color-primary)]"
        checked={value}
        onChange={(e) => onChange(e.target.checked)}
        data-testid="agents-too"
      />
      <span>
        <span className="block text-body">Disconnect agents too</span>
        <span className="block text-caption text-text-muted">
          Claude and other agents and scripts then have to be connected again.
        </span>
      </span>
    </label>
  );
}

function DeviceRow({ device: d, onSignOut }: { device: Device; onSignOut: () => void }) {
  const Icon = d.kind === 'device' ? Smartphone : Monitor;
  return (
    <div className="flex min-h-[72px] items-center gap-4 py-3 pr-2 pl-4" data-testid="device-row">
      <span className="flex w-6 flex-none justify-center text-text-muted">
        <Icon size={22} strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-body">{d.name}</p>
        <p className="text-caption text-text-muted">
          {d.current ? 'This device' : `Used ${ago(d.lastUsedAt)}`} · signed in {ago(d.signedInAt)}
        </p>
      </div>
      {!d.current && (
        <button
          type="button"
          className="btn btn-sm btn-text !text-danger"
          onClick={onSignOut}
          aria-label={`Sign out ${d.name}`}
        >
          Sign out
        </button>
      )}
    </div>
  );
}

function SignOutDialog({
  leaving,
  onClose,
}: {
  leaving: Device | 'others' | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const say = useSnack();
  const all = leaving === 'others';
  const [agentsToo, setAgentsToo] = useState(false);
  const close = () => {
    setAgentsToo(false);
    onClose();
  };
  const signOut = useMutation({
    mutationFn: (d: Device | 'others') =>
      d === 'others' ? api.signOutOthers({ disconnectAgents: agentsToo }) : api.signOutDevice(d.id),
    onSuccess: (_r, d) => {
      close();
      if (agentsToo) void qc.invalidateQueries({ queryKey: qk.connections });
      say(d === 'others' ? 'Signed out your other devices.' : `Signed out ${d.name}.`);
    },
    onError: (e) => say(errorMessage(e)),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.devices }),
  });
  return (
    <Dialog
      open={!!leaving}
      onClose={close}
      title={all ? 'Sign out your other devices?' : `Sign out ${leaving?.name ?? ''}?`}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn btn-primary" onClick={close} data-autofocus>
            {all ? 'Keep them' : 'Keep it'}
          </button>
          <button
            type="button"
            className="btn btn-danger-outline"
            onClick={() => leaving && signOut.mutate(leaving)}
            disabled={signOut.isPending}
            data-testid="sign-out-yes"
          >
            Sign out
          </button>
        </>
      }
    >
      <p className="text-body">
        {all
          ? 'You’ll have to sign in on them again. AI agents you connected stay connected, unless you choose otherwise.'
          : 'You’ll have to sign in there again.'}
      </p>
      {all && (
        <div className="pt-3">
          <AgentsToo value={agentsToo} onChange={setAgentsToo} />
        </div>
      )}
    </Dialog>
  );
}

function PasswordDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const say = useSnack();
  const me = useQuery(meQuery);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [agentsToo, setAgentsToo] = useState(false);
  const [err, setErr] = useState<{ current?: string; next?: string }>({});
  const change = useMutation({
    mutationFn: () =>
      api.changePassword({
        currentPassword: current,
        newPassword: next,
        disconnectAgents: agentsToo,
      }),
    onSuccess: () => {
      onClose();
      if (agentsToo) void qc.invalidateQueries({ queryKey: qk.connections });
      void qc.invalidateQueries({ queryKey: qk.devices });
      say('Password changed. Your other devices are signed out.');
    },
    onError: (e) => {
      const about = e instanceof ApiError && e.code === 'wrong_password' ? 'current' : 'next';
      setErr({ [about]: errorMessage(e) });
    },
  });
  const submit = () => {
    const errs: typeof err = {};
    if (!current) errs.current = 'Enter your current password.';
    if (next.length < 10) errs.next = 'Use at least 10 characters.';
    setErr(errs);
    if (!errs.current && !errs.next) change.mutate();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Change password"
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="password-form"
            className="btn btn-primary"
            disabled={change.isPending}
            data-testid="password-save"
          >
            {change.isPending && <Spinner className="!h-4 !w-4" label="Changing the password" />}{' '}
            Change password
          </button>
        </>
      }
    >
      <form
        id="password-form"
        className="flex flex-col gap-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {/* For password managers: whose password it is. */}
        <input
          type="text"
          autoComplete="username"
          value={me.data?.user.email ?? ''}
          readOnly
          hidden
        />
        <PasswordField
          id="current-password"
          label="Current password"
          value={current}
          onChange={setCurrent}
          error={err.current}
        />
        <PasswordField
          id="new-password"
          label="New password"
          value={next}
          onChange={setNext}
          error={err.next}
          hint="At least 10 characters."
        />
        <AgentsToo value={agentsToo} onChange={setAgentsToo} />
      </form>
    </Dialog>
  );
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  error,
  hint,
}: {
  id: 'current-password' | 'new-password';
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | undefined;
  hint?: string;
}) {
  const note = error ?? hint;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input"
        type="password"
        autoComplete={id}
        value={value}
        maxLength={1024}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        aria-describedby={note ? `${id}-note` : undefined}
      />
      {note && (
        <p id={`${id}-note`} className={error ? 'err' : 'text-caption text-text-muted'}>
          {note}
        </p>
      )}
    </div>
  );
}
