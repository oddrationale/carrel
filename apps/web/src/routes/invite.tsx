import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, ExternalLink } from 'lucide-react';
import { api, ApiError, errorMessage, qk, queryClient } from '../lib/api';
import { CodeBox } from '../components/CodeBox';
import { InstallSteps } from '../components/InstallHint';
import { DeviceCode } from '../components/OneTimeCode';
import { EmailCodeField } from '../components/EmailCode';
import { isIOS, isStandalone } from '../lib/ios';
import { loadDraft, saveDraft, type InvitationDraft } from '../lib/invitation-draft';
import { forgetSending } from '../lib/upload';
import { AuthFrame, CODE_INPUT, deviceName, FormError } from './auth';
import { meQuery, newSession } from '../lib/places';

const APP = 'https://github.com/oddrationale/carrel/releases/latest';

/**
 * Accepting an invitation, from its link (`/invite#…`) or with its code typed. Opening the page sends nothing, so
 * a preview of the link uses nothing up. What was filled in stays in this tab: phones reload a page after a look at
 * the mail app.
 */
export function InvitePage() {
  const hash = useLocation({ select: (l) => (l.pathname === '/invite' ? l.hash : '') });
  const navigate = useNavigate();
  const [saved, setSaved] = useState(loadDraft);
  const [code, setCode] = useState(hash || saved?.code || '');
  const draft = saved?.details ? saved : null;
  const fromLink = !!hash || (!!saved && !draft);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const current = revision.current;
  const keep = (d: InvitationDraft | null) => {
    // A response for an earlier link must not replace the one open now.
    if (current !== revision.current) return false;
    saveDraft(d);
    setSaved(d);
    if (d) setCode('');
    return true;
  };
  const refused = (message: string) => {
    if (!keep(null)) return;
    if (draft) setCode(draft.code);
    setError(message);
  };

  // Keep the code in this tab before replacing the history entry that brought it here.
  useLayoutEffect(() => {
    if (!hash) return;
    revision.current += 1;
    const pending = { code: hash };
    saveDraft(pending);
    setSaved(pending);
    setCode(hash);
    setError(null);
    setBusy(false);
    void navigate({ to: '/invite', hash: '', replace: true });
  }, [hash, navigate]);

  async function look(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!code.trim()) return setError('Enter the invitation code.');
    setBusy(true);
    try {
      const details = await api.lookAtInvitation(code);
      keep({ code, details, name: details.name, email: details.email ?? '' });
    } catch (err) {
      if (current !== revision.current) return;
      if (err instanceof ApiError && err.code === 'bad_code') refused(errorMessage(err));
      else setError(errorMessage(err));
    } finally {
      if (current === revision.current) setBusy(false);
    }
  }

  if (draft) return <Accept draft={draft} onDraft={keep} onUseless={refused} />;
  return (
    <AuthFrame title="You’re invited to Carrel" sub="Your ebooks and audiobooks, on any device.">
      <form className="flex flex-col gap-5" onSubmit={look} noValidate>
        {!(fromLink && !error) && (
          <div className="field">
            <label htmlFor="code">Invitation code</label>
            <input
              id="code"
              {...CODE_INPUT}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              aria-invalid={!!error}
              aria-describedby={error ? 'code-err' : undefined}
              autoFocus
            />
            {error && (
              <p className="err" id="code-err" role="alert">
                <CircleAlert size={16} className="flex-none" /> {error}
              </p>
            )}
          </div>
        )}
        <SignedInAs />
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Loading…' : 'Continue'}
        </button>
        <Link
          to="/login"
          search={{ redirect: undefined }}
          className="btn btn-text -my-2 self-center"
        >
          I have an account
        </Link>
      </form>
    </AuthFrame>
  );
}

/** Someone else's account may be open here, for example on a shared computer. */
function SignedInAs() {
  const me = useQuery({ queryKey: ['invite', 'me'], queryFn: api.me, retry: false });
  if (!me.data?.user) return null;
  return (
    <p className="text-caption text-text-muted" data-testid="signed-in-as">
      Accepting this invitation signs out {me.data.user.name}.
    </p>
  );
}

type Draft = InvitationDraft;

function Accept({
  draft,
  onDraft,
  onUseless,
}: {
  draft: Draft;
  onDraft: (d: Draft | null) => boolean;
  onUseless: (message: string) => void;
}) {
  const { code, details, name, email, request } = draft;
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [digits, setDigits] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [errors, setErrors] = useState<{
    name?: string;
    email?: string;
    password?: string;
    digits?: string;
    form?: string;
  }>({});
  const [busy, setBusy] = useState<'accept' | 'email' | null>(null);
  const address = email.trim().toLowerCase();
  const needsCode = !(details.emailNeedsNoCode && address === details.email);
  const edit = (d: Partial<Draft>) => onDraft({ ...draft, ...d });
  const back = () => {
    const { request: _, ...rest } = draft;
    onDraft(rest);
    setDigits('');
    setNote(null);
  };

  async function failed(err: unknown) {
    const message = errorMessage(err);
    const about = err instanceof ApiError ? err.code : '';
    if (about === 'bad_code') return onUseless(message);
    if (about === 'email_taken') {
      back();
      return setErrors({ email: message });
    }
    if (about === 'wrong_code' || about === 'code_over') return setErrors({ digits: message });
    // Passwords were turned off or on since this page was opened.
    if (['passwords_off', 'password_needed', 'email_code_needed'].includes(about)) {
      try {
        edit({ details: await api.lookAtInvitation(code) });
      } catch (lookupError) {
        if (lookupError instanceof ApiError && lookupError.code === 'bad_code')
          return onUseless(errorMessage(lookupError));
      }
    }
    setErrors({ form: message });
  }

  function right(): boolean {
    const errs: typeof errors = {};
    if (!name.trim()) errs.name = 'Enter your name.';
    if (!/^\S+@\S+\.\S+$/.test(address)) errs.email = 'Enter a valid email address.';
    if (details.password && password.length < 10) errs.password = 'Use at least 10 characters.';
    setErrors(errs);
    return !Object.keys(errs).length;
  }

  async function sendEmail(again = false) {
    setBusy('email');
    setErrors({});
    setNote(null);
    try {
      const made = await api.emailForInvitation({
        code,
        email: address,
        ...(request ? { request } : {}),
      });
      edit({ request: made.request });
      if (again) setNote('Email sent.');
    } catch (err) {
      await failed(err);
    } finally {
      setBusy(null);
    }
  }

  async function accept() {
    setBusy('accept');
    setErrors({});
    try {
      const { user } = await api.acceptInvitation({
        code,
        name: name.trim(),
        email: address,
        ...(needsCode && request ? { emailCode: { request, code: digits } } : {}),
        ...(details.password ? { password } : {}),
        kind: 'web',
        deviceName: deviceName(),
      });
      const stillOpen = onDraft(null);
      // (This browser may have been signed in as someone else.)
      forgetSending();
      queryClient.clear();
      newSession(user.id);
      queryClient.setQueryData(qk.me, { user });
      if (stillOpen) await navigate({ to: '/welcome', replace: true });
    } catch (err) {
      await failed(err);
    } finally {
      setBusy(null);
    }
  }

  if (needsCode && request)
    return (
      <AuthFrame
        title="Check your email"
        sub={
          <>
            We sent a code to <span className="break-words text-text">{address}</span>.
          </>
        }
      >
        <form
          className="flex flex-col gap-5"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setNote(null);
            // (After a reload the password has to be typed again: it isn't kept.)
            if (details.password && password.length < 10) return back();
            if (digits.replace(/\D/g, '').length !== 6)
              return setErrors({ digits: 'Enter the 6-digit code.' });
            void accept();
          }}
        >
          <EmailCodeField value={digits} onChange={setDigits} error={errors.digits} />
          <p className="text-caption text-text-muted" role="status">
            {note ?? 'The code works for 15 minutes. If it doesn’t arrive, check your spam folder.'}
          </p>
          {errors.form && <FormError>{errors.form}</FormError>}
          <button type="submit" className="btn btn-primary btn-block" disabled={!!busy}>
            {busy === 'accept' ? 'Creating account…' : 'Create account'}
          </button>
          <div className="-my-2 flex flex-col items-center">
            <button
              type="button"
              className="btn btn-text"
              onClick={() => void sendEmail(true)}
              disabled={!!busy}
            >
              {busy === 'email' ? 'Sending…' : 'Send again'}
            </button>
            <button type="button" className="btn btn-text" onClick={back} disabled={!!busy}>
              Back
            </button>
          </div>
        </form>
      </AuthFrame>
    );

  const noWay = needsCode && !details.canSend;
  return (
    <AuthFrame
      title="Create your account"
      sub={`On ${details.serverName === 'Carrel' ? location.host : details.serverName}`}
    >
      <form
        className="flex flex-col gap-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (right()) void (needsCode ? sendEmail() : accept());
        }}
      >
        <div className="field">
          <label htmlFor="name">Your name</label>
          <input
            id="name"
            className="input"
            autoComplete="name"
            maxLength={200}
            value={name}
            onChange={(e) => edit({ name: e.target.value })}
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? 'name-err' : undefined}
          />
          {errors.name && (
            <p className="err" id="name-err">
              <CircleAlert size={16} className="flex-none" /> {errors.name}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            className="input"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => edit({ email: e.target.value })}
            // (Without email from this server, only the address in the invitation works.)
            readOnly={!details.canSend && details.emailNeedsNoCode}
            aria-invalid={!!errors.email}
            aria-describedby="email-note"
          />
          <p id="email-note" className={errors.email ? 'err' : 'text-caption text-text-muted'}>
            {errors.email ?? 'You use this address to sign in.'}
          </p>
        </div>
        {details.password && (
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              className="input"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={!!errors.password}
              aria-describedby="password-note"
            />
            <p
              id="password-note"
              className={errors.password ? 'err' : 'text-caption text-text-muted'}
            >
              {errors.password ?? 'At least 10 characters.'}
            </p>
          </div>
        )}
        <div className="rounded-[12px] bg-surface-2 px-4 py-3 text-caption" data-testid="who-sees">
          <p>
            Other people can’t see your books or notes until you share them. The admin of this
            server can access all files and backups, including yours.
          </p>
        </div>
        {noWay && (
          <FormError>
            This server can’t send email now, so it can’t confirm your address. Ask for an
            invitation with your address in it.
          </FormError>
        )}
        {errors.form && <FormError>{errors.form}</FormError>}
        <button type="submit" className="btn btn-primary btn-block" disabled={!!busy || noWay}>
          {busy ? 'Loading…' : needsCode ? 'Email me a code' : 'Create account'}
        </button>
      </form>
    </AuthFrame>
  );
}

/** After accepting: getting Carrel onto one's own phone, in the way that works on it. */
export function WelcomePage() {
  const me = useQuery(meQuery);

  const android = /Android/.test(navigator.userAgent);
  return (
    <AuthFrame title={me.data ? `Welcome, ${me.data.user.name}` : 'Welcome'}>
      <div className="flex flex-col gap-6" data-testid="welcome">
        {isIOS && !isStandalone ? (
          <>
            <section className="flex flex-col gap-3">
              <h2 className="text-heading">Add Carrel to your home screen</h2>

              <InstallSteps />
            </section>
            <section className="flex flex-col gap-3">
              <h2 className="text-heading">Sign in</h2>
              <p className="text-body">
                Create a code here and copy it. Open Carrel from the new icon, choose “Use a
                one-time code” and paste it.
              </p>
              <DeviceCode />
            </section>
          </>
        ) : android ? (
          <>
            <section className="flex flex-col items-start gap-3">
              <h2 className="text-heading">Get the Android app</h2>
              <p className="text-body">
                On the download page, open Assets and tap the file that ends in .apk. Then open the
                file from your Downloads.
              </p>
              <a className="btn btn-sm" href={APP} target="_blank" rel="noreferrer">
                <ExternalLink size={18} /> Download page
              </a>
              <p className="text-body">
                If Android blocks the install, tap Settings, turn on Allow from this source, then go
                back and tap Install.
              </p>
            </section>
            <section className="flex flex-col gap-3">
              <h2 className="text-heading">Sign in</h2>
              <p className="text-body">Open the app and enter this server address.</p>
              <Address />
              <p className="text-body">
                Tap Continue. Create a code here. In the app, choose “Use a one-time code” and enter
                it.
              </p>
              <DeviceCode />
            </section>
          </>
        ) : (
          <section className="flex flex-col gap-3">
            <h2 className="text-heading">On your phone</h2>
            <p className="text-body">
              On iPhone or iPad, open this address in Safari. On Android,{' '}
              <a className="text-primary underline" href={APP} target="_blank" rel="noreferrer">
                get the app
              </a>
              .
            </p>
            <Address />
            <p className="text-body">
              To sign in, choose “Use a one-time code” and enter a code from here.
            </p>
            <DeviceCode />
          </section>
        )}
        <p className="text-caption text-text-muted">
          You can do this later in Settings → Devices and password.
        </p>
        <Link to="/" search={{}} className="btn btn-primary btn-block">
          Open library
        </Link>
      </div>
    </AuthFrame>
  );
}

const Address = () => (
  <div className="flex flex-col gap-1">
    <p className="text-label text-text-muted">Server address</p>
    <CodeBox code={location.origin} label="the server address" />
  </div>
);
