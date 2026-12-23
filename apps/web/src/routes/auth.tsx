import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';
import { api, ApiError, errorMessage, qk, queryClient } from '../lib/api';
import { ownPath } from '../lib/redirect';
import { LogoMark } from '../components/icons';

export function AuthFrame({
  title,
  sub,
  children,
}: {
  title: string;
  sub?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg px-4 pt-[calc(40px+var(--safe-top))] pb-[calc(40px+var(--safe-bottom))]">
      <div className="w-full max-w-[420px]">
        <div className="mb-8 flex flex-col items-center gap-5 text-center">
          <LogoMark size={56} tile />
          <div>
            <h1 className="text-title">{title}</h1>
            {sub && <p className="mt-2 text-caption text-text-muted">{sub}</p>}
          </div>
        </div>
        <div className="card p-6 sm:p-8" style={{ boxShadow: 'var(--shadow-sheet)' }}>
          {children}
        </div>
        <p className="mt-6 text-center text-caption text-text-muted">
          Carrel 0.1 · open source, MIT licence
        </p>
      </div>
    </div>
  );
}

export function FormError({ children }: { children: ReactNode }) {
  return (
    <p
      className="flex items-start gap-2 rounded-[10px] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-2 text-caption text-danger"
      role="alert"
    >
      <CircleAlert size={18} className="mt-px flex-none" />
      <span>{children}</span>
    </p>
  );
}

function deviceName() {
  const ua = navigator.userAgent;
  const browser = /Firefox\//.test(ua)
    ? 'Firefox'
    : /Edg\//.test(ua)
      ? 'Edge'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Mac OS X/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} on ${os}` : browser;
}

export function LoginPage() {
  const search = useSearch({ from: '/login' });
  const navigate = useNavigate();
  const status = useQuery({ queryKey: qk.status, queryFn: api.status });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.login({
        email: email.trim(),
        password,
        kind: 'web',
        deviceName: deviceName(),
      });
      queryClient.setQueryData(qk.me, { user: res.user });
      await navigate({ to: ownPath(search.redirect), replace: true });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.code === 'invalid_credentials'))
        setError('That email and password don’t match.');
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title="Sign in to Carrel"
      sub={status.data?.serverName ? `${status.data.serverName} · ${location.host}` : location.host}
    >
      <form className="flex flex-col gap-5" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            className="input"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {error && <FormError>{error}</FormError>}
        <button type="submit" className="btn btn-primary btn-block mt-1" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <Link to="/code" search={search} className="btn btn-text -my-2 self-center">
          Use a one-time code
        </Link>
      </form>
    </AuthFrame>
  );
}

/** For codes: letters and digits, so not a numeric keyboard. */
const CODE_INPUT = {
  className: 'input font-mono',
  autoComplete: 'one-time-code',
  autoCapitalize: 'characters',
  autoCorrect: 'off',
  spellCheck: false,
  maxLength: 100,
} as const;

/** Sign in with a one-time code, typed or from a link, and choose a new password if you like. */
export function CodePage() {
  const search = useSearch({ from: '/code' });
  const { hash } = useLocation();
  const navigate = useNavigate();
  const [code, setCode] = useState(hash);
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ code?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);

  // Out of the address, so it isn't kept in the history or shown to whoever looks on.
  useEffect(() => {
    if (!hash) return;
    setCode(hash);
    // (What was said about the code before this one.)
    setErrors({});
    void navigate({ to: '/code', search, hash: '', replace: true });
  }, [hash, navigate, search]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs: typeof errors = {};
    if (!code.trim()) errs.code = 'Enter the code.';
    if (password && password.length < 10) errs.password = 'Use at least 10 characters.';
    setErrors(errs);
    if (errs.code || errs.password) return;
    setBusy(true);
    try {
      const res = await api.signInWithCode({
        code,
        ...(password ? { newPassword: password } : {}),
        kind: 'web',
        deviceName: deviceName(),
      });
      // (This browser may have been signed in as someone else.)
      queryClient.clear();
      queryClient.setQueryData(qk.me, { user: res.user });
      await navigate({ to: ownPath(search.redirect), replace: true });
    } catch (err) {
      setErrors({ code: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title="Use a one-time code"
      sub="For when you can’t sign in with your password. Whoever runs this server can make one for you."
    >
      <form className="flex flex-col gap-5" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="code">Code</label>
          <input
            id="code"
            {...CODE_INPUT}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            aria-invalid={!!errors.code}
            aria-describedby={errors.code ? 'code-err' : undefined}
            autoFocus
          />
          {errors.code && (
            <p className="err" id="code-err">
              <CircleAlert size={16} className="flex-none" /> {errors.code}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="new-password">New password, if you want one</label>
          <input
            id="new-password"
            className="input"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!errors.password}
            aria-describedby="new-password-note"
          />
          <p
            id="new-password-note"
            className={errors.password ? 'err' : 'text-caption text-text-muted'}
          >
            {errors.password ?? 'At least 10 characters. It signs out your other devices.'}
          </p>
        </div>
        <button type="submit" className="btn btn-primary btn-block mt-1" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <Link
          to="/login"
          search={{ redirect: search.redirect }}
          className="btn btn-text -my-2 self-center"
        >
          Use your password
        </Link>
      </form>
    </AuthFrame>
  );
}

export function SetupPage() {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{
    code?: string;
    name?: string;
    email?: string;
    password?: string;
    form?: string;
  }>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs: typeof errors = {};
    if (!code.trim()) errs.code = 'Enter the setup code.';
    if (!name.trim()) errs.name = 'Add your name.';
    if (!/^\S+@\S+\.\S+$/.test(email.trim()))
      errs.email = 'Enter an email address, like you@example.com.';
    if (password.length < 10) errs.password = 'Use at least 10 characters.';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      const res = await api.setup({
        code,
        name: name.trim(),
        email: email.trim(),
        password,
        deviceName: deviceName(),
      });
      queryClient.setQueryData(qk.me, { user: res.user });
      queryClient.setQueryData(qk.status, (s: unknown) =>
        s ? { ...(s as object), setupNeeded: false } : s,
      );
      await navigate({ to: '/', search: {}, replace: true });
    } catch (err) {
      const about = err instanceof ApiError && err.code === 'bad_setup_code' ? 'code' : 'form';
      setErrors({ [about]: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  const field = (
    id: 'code' | 'name' | 'email' | 'password',
    label: string,
    input: ReactNode,
    hint?: string,
  ) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {input}
      {errors[id] ? (
        <p className="err" id={`${id}-err`}>
          <CircleAlert size={16} className="flex-none" /> {errors[id]}
        </p>
      ) : hint ? (
        <p className="text-caption text-text-muted" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );

  return (
    <AuthFrame
      title="Set up Carrel"
      sub="Create the owner account for this server. You’ll use it to sign in on the web and on your phone."
    >
      <form className="flex flex-col gap-5" onSubmit={submit} noValidate>
        {field(
          'code',
          'Setup code',
          <input
            id="code"
            {...CODE_INPUT}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            aria-invalid={!!errors.code}
            aria-describedby={errors.code ? 'code-err' : 'code-hint'}
            autoFocus
          />,
          'It’s in the server’s log, so only you can set it up.',
        )}
        {field(
          'name',
          'Your name',
          <input
            id="name"
            className="input"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? 'name-err' : undefined}
          />,
        )}
        {field(
          'email',
          'Email',
          <input
            id="email"
            className="input"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={!!errors.email}
            aria-describedby={errors.email ? 'email-err' : undefined}
          />,
        )}
        {field(
          'password',
          'Password',
          <input
            id="password"
            className="input"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!errors.password}
            aria-describedby={errors.password ? 'password-err' : 'password-hint'}
          />,
          'At least 10 characters.',
        )}
        {errors.form && <FormError>{errors.form}</FormError>}
        <button type="submit" className="btn btn-primary btn-block mt-1" disabled={busy}>
          {busy ? 'Creating your account…' : 'Create account'}
        </button>
      </form>
    </AuthFrame>
  );
}
