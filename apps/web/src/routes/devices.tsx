import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Monitor, Smartphone } from 'lucide-react';
import type { Device } from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { Dialog } from '../components/Dialog';
import { useSnack } from '../components/Snackbar';
import { PageLoading, Spinner } from '../components/ui';
import { ago, plural } from '../lib/format';

/** One line for Settings: "Signed in on 3 devices". */
export const devicesLine = (devices: Device[] | undefined): string =>
  devices ? `Signed in on ${plural(devices.length, 'device')}` : ' ';

/** Settings → Devices and password: where you're signed in, signing out there, and a new password. */
export function DevicesPage() {
  const devices = useQuery({ queryKey: qk.devices, queryFn: api.devices });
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

      <section aria-labelledby="pw-h">
        <h2 id="pw-h" className="group-label">
          Password
        </h2>
        <div className="card flex min-h-[72px] items-center gap-4 py-3 pr-3 pl-4">
          <p className="min-w-0 flex-1 text-caption text-text-muted">
            A new password signs out your other devices.
          </p>
          <button
            type="button"
            className="btn btn-sm flex-none"
            onClick={() => setChanging(true)}
            data-testid="change-password"
          >
            Change password
          </button>
        </div>
      </section>

      <SignOutDialog leaving={leaving} onClose={() => setLeaving(null)} />
      {changing && <PasswordDialog onClose={() => setChanging(false)} />}
    </div>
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
  const signOut = useMutation({
    mutationFn: (d: Device | 'others') =>
      d === 'others' ? api.signOutOthers() : api.signOutDevice(d.id),
    onSuccess: (_r, d) => {
      onClose();
      say(d === 'others' ? 'Signed out your other devices.' : `Signed out ${d.name}.`);
    },
    onError: (e) => say(errorMessage(e)),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.devices }),
  });
  return (
    <Dialog
      open={!!leaving}
      onClose={onClose}
      title={all ? 'Sign out your other devices?' : `Sign out ${leaving?.name ?? ''}?`}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus>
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
          ? 'You’ll have to sign in on them again. AI agents you connected stay connected.'
          : 'You’ll have to sign in there again.'}
      </p>
    </Dialog>
  );
}

function PasswordDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const say = useSnack();
  const me = useQuery({ queryKey: qk.me, queryFn: api.me });
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [err, setErr] = useState<{ current?: string; next?: string }>({});
  const change = useMutation({
    mutationFn: () => api.changePassword({ currentPassword: current, newPassword: next }),
    onSuccess: () => {
      onClose();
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
