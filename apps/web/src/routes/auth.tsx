import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';
import { PRIVACY_URL, TERMS_URL, type User } from '@carrel/shared';
import { ABOUT } from '../lib/about';
import { api, ApiError, errorMessage, qk, queryClient } from '../lib/api';
import { ownPath } from '../lib/redirect';
import { sender } from '../lib/upload';
import type { PendingEmail } from '../lib/pending-email';
import { EmailCodeField, usePendingEmail } from '../components/EmailCode';
import { LogoMark } from '../components/icons';
import { newSession } from '../lib/places';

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
        <p className="mt-6 text-center text-caption text-text-muted">{ABOUT}</p>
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

/** Under the button of each screen where someone signs in or makes an account. */
export function AcceptTerms() {
  const link = (href: string, words: string) => (
    <a href={href} target="_blank" rel="noreferrer" className="text-primary underline">
      {words}
    </a>
  );
  return (
    <p className="-mt-2 text-center text-caption text-text-muted">
      By signing in, you accept the {link(TERMS_URL, 'terms')} and{' '}
      {link(PRIVACY_URL, 'privacy policy')}.
    </p>
  );
}

export function deviceName() {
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
  const [pending, setPending] = usePendingEmail('sign-in');
  const [email, setEmail] = useState(pending?.email ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'password' | 'email' | null>(null);
  // (Until the server has said.)
  const { password: byPassword, email: byEmail } = status.data?.signIn ?? {
    password: true,
    email: false,
  };

  async function signedIn(user: User) {
    setPending(null);
    newSession(user.id);
    queryClient.setQueryData(qk.me, { user });
    await navigate({ to: ownPath(search.redirect), replace: true });
    // (It may say that a link was made for them, which isn't in the answer.)
    void queryClient.invalidateQueries({ queryKey: qk.me });
  }

  async function withPassword() {
    setError(null);
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setBusy('password');
    try {
      const res = await api.login({
        email: email.trim(),
        password,
        kind: 'web',
        deviceName: deviceName(),
      });
      await signedIn(res.user);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.code === 'invalid_credentials'))
        setError('Wrong email or password.');
      else setError(errorMessage(err));
      // (They may have been turned off since this page was opened.)
      if (err instanceof ApiError && err.code === 'passwords_off') void status.refetch();
    } finally {
      setBusy(null);
    }
  }

  async function withEmail() {
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    setBusy('email');
    try {
      const { request } = await api.askForEmail({ email: email.trim() });
      setPending({ email: email.trim(), request, at: Date.now() });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (pending)
    return (
      <CheckEmail
        pending={pending}
        onPending={setPending}
        onSignedIn={signedIn}
        codeSearch={search}
      />
    );
  return (
    <AuthFrame
      title="Sign in to Carrel"
      sub={status.data?.serverName ? `${status.data.serverName} · ${location.host}` : location.host}
    >
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          void (byPassword ? withPassword() : withEmail());
        }}
        noValidate
      >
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
        {byPassword && (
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
        )}
        {error && <FormError>{error}</FormError>}
        <button type="submit" className="btn btn-primary btn-block mt-1" disabled={!!busy}>
          {byPassword
            ? busy === 'password'
              ? 'Signing in…'
              : 'Sign in'
            : busy
              ? 'Sending…'
              : 'Email me a code'}
        </button>
        <AcceptTerms />
        <div className="-my-2 flex flex-col items-center">
          {byPassword && byEmail && (
            <button
              type="button"
              className="btn btn-text"
              onClick={() => void withEmail()}
              disabled={!!busy}
              data-testid="email-me"
            >
              {busy === 'email' ? 'Sending…' : 'Email me a code'}
            </button>
          )}
          <Link to="/code" search={search} className="btn btn-text">
            Use a one-time code
          </Link>
        </div>
      </form>
    </AuthFrame>
  );
}

/** Waiting for the email: its 6-digit code goes here. */
function CheckEmail({
  pending,
  onPending,
  onSignedIn,
  codeSearch,
}: {
  pending: PendingEmail;
  onPending: (p: PendingEmail | null) => void;
  onSignedIn: (user: User) => Promise<void>;
  codeSearch: { redirect?: string | undefined };
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<'code' | 'email' | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setNote(null);
    if (code.replace(/\D/g, '').length !== 6) {
      setError('Enter the 6-digit code.');
      return;
    }
    setError(null);
    setBusy('code');
    try {
      const res = await api.signInWithEmailCode({
        request: pending.request,
        code,
        kind: 'web',
        deviceName: deviceName(),
      });
      await onSignedIn(res.user);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function again() {
    setError(null);
    setNote(null);
    setBusy('email');
    try {
      const { email, request: before } = pending;
      const { request } = await api.askForEmail({ email, request: before });
      onPending({ email, request, at: Date.now() });
      setNote('Email sent.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <AuthFrame
      title="Check your email"
      sub={
        <>
          If there’s an account for <span className="break-words text-text">{pending.email}</span>,
          we sent a code.
        </>
      }
    >
      <form className="flex flex-col gap-5" onSubmit={submit} noValidate>
        <EmailCodeField value={code} onChange={setCode} error={error} />
        <p className={note ? 'text-caption text-text-muted' : 'sr-only'} role="status">
          {note}
        </p>
        <button type="submit" className="btn btn-primary btn-block mt-1" disabled={!!busy}>
          {busy === 'code' ? 'Signing in…' : 'Sign in'}
        </button>
        <AcceptTerms />
        <div className="-my-2 flex flex-col items-center">
          <button
            type="button"
            className="btn btn-text"
            onClick={() => void again()}
            disabled={!!busy}
          >
            {busy === 'email' ? 'Sending…' : 'Send again'}
          </button>
          <Link
            to="/login"
            search={{ redirect: codeSearch.redirect }}
            className="btn btn-text"
            onClick={() => onPending(null)}
          >
            Back
          </Link>
        </div>
      </form>
    </AuthFrame>
  );
}

/** For codes: letters and digits, so not a numeric keyboard. */
export const CODE_INPUT = {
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
  // (On the way to the invitation page this one is still there, and must leave that one's code alone.)
  const hash = useLocation({ select: (l) => (l.pathname === '/code' ? l.hash : '') });
  const navigate = useNavigate();
  const status = useQuery({ queryKey: qk.status, queryFn: api.status });
  const byPassword = status.data?.signIn?.password ?? true;
  const [code, setCode] = useState(hash);
  const [fromLink, setFromLink] = useState(!!hash);
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ code?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);

  // Out of the address, so it isn't kept in the history or shown to whoever looks on.
  useEffect(() => {
    if (!hash) return;
    setCode(hash);
    setFromLink(true);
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
        ...(byPassword && password ? { newPassword: password } : {}),
        kind: 'web',
        deviceName: deviceName(),
      });
      // (This browser may have been signed in as someone else.)
      sender.forget();
      queryClient.clear();
      newSession(res.user.id);
      queryClient.setQueryData(qk.me, { user: res.user });
      await navigate({ to: ownPath(search.redirect), replace: true });
      // (It may say that a link was made for them, which isn't in the answer.)
      void queryClient.invalidateQueries({ queryKey: qk.me });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'is_invitation') {
        await navigate({ to: '/invite', hash: code.slice(code.indexOf('#') + 1).trim() });
        return;
      }
      setErrors({ code: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title={fromLink ? 'Sign in to Carrel' : 'Use a one-time code'}
      sub={
        fromLink
          ? undefined
          : 'On a signed-in device, open Settings → Devices and password. Or ask your admin.'
      }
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
        {byPassword && (
          <div className="field">
            <label htmlFor="new-password">New password (optional)</label>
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
              {errors.password ?? 'Signs out other devices.'}
            </p>
          </div>
        )}
        <button type="submit" className="btn btn-primary btn-block mt-1" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <AcceptTerms />
        <Link
          to="/login"
          search={{ redirect: search.redirect }}
          className="btn btn-text -my-2 self-center"
        >
          {' '}
          Back to sign-in{' '}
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
    if (!name.trim()) errs.name = 'Enter your name.';
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) errs.email = 'Enter a valid email address.';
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
      newSession(res.user.id);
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
    <AuthFrame title="Set up Carrel" sub="Create the admin account.">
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
          'It’s in the server log.',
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
          {busy ? 'Creating account…' : 'Create account'}
        </button>
        <AcceptTerms />
      </form>
    </AuthFrame>
  );
}
