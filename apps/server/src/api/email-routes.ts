/**
 * Signing in with a code sent by email, and the address it goes to (services/email-codes.ts).
 *
 * Anyone can ask for an email here, so there are limits: on asking from one place, on what one address gets, and
 * on what strangers can use of the server's emails for a day (services/mail.ts). Browsers an account has signed in
 * with and places where Carrel is in use are counted apart, so that a stranger can't keep its owner out.
 */
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import {
  ApiErrorBody,
  AuthResponse,
  ConfirmEmailCodeRequest,
  ConfirmEmailRequest,
  EmailCodeResponse,
  EmailCodeSignInRequest,
  EmailSignInRequest,
  OkResponse,
  PasswordsRequest,
  SignInSettings,
} from '@carrel/shared';
import { hashToken, RateLimiter } from '../lib/auth.js';
import { clientAddress } from '../lib/client-address.js';
import { badRequest, HttpError } from '../lib/http.js';
import { knownBrowser } from '../lib/known-browser.js';
import { log } from '../lib/log.js';
import type { RecentAddresses } from '../lib/recent-addresses.js';
import type { AppCtx } from '../services/context.js';
import {
  askedFor,
  confirmEmail,
  EMAIL_CODE_MINUTES,
  makeEmailCode,
  personByEmail,
  signInSettings,
  signInWithEmailCode,
} from '../services/email-codes.js';
import { MailError, type Mail } from '../services/mail.js';
import { addressChangedMail, confirmMail, signInMail } from '../services/mail-texts.js';
import {
  codeLink,
  passwordsOn,
  signedInLately,
  turnPasswordsOff,
  type NewDevice,
} from '../services/sign-in.js';
import { BROWSER_COOKIE, callerKey, onlyOwnPages } from './auth.js';
import { bodyOf, ctxOf, errors, json, newRouter, type AuthUser } from './common.js';
import { ANYONE, IN_APP, OWNER, route } from './needs.js';

const MINUTES = 60_000;
const DAY = 24 * 60 * MINUTES;
/** How long someone who asks for an email in the app waits for the mail server's answer. */
const PATIENCE_MS = 10_000;

/** A few in a short time, and more in a day. What the first refuses doesn't count for the second. */
const limits = (few: number, windowMs: number, inADay: number) => {
  const all = [new RateLimiter(few, windowMs), new RateLimiter(inADay, DAY)];
  return { hit: (key: string) => all.every((l) => l.hit(key)) };
};

interface Helpers {
  tryCode: (c: Context) => { right: () => void };
  deviceOf: (
    c: Context,
    body: { deviceName?: string | undefined; kind?: NewDevice['kind'] | undefined },
  ) => NewDevice;
  signedIn: (c: Context, device: NewDevice, token: string, user: AuthUser) => AuthResponse;
}

export function emailRoutes(
  app: AppCtx,
  inUse: RecentAddresses,
  { tryCode, deviceOf, signedIn }: Helpers,
) {
  const r = newRouter();
  const asksFrom = limits(10, 15 * MINUTES, 40);
  const asksByStrangers = limits(3, 15 * MINUTES, 10);
  const asksByKnown = limits(5, 15 * MINUTES, 20);
  const asksInApp = limits(5, 60 * MINUTES, 10);
  // Each email's 6-digit code takes five tries. This is for whoever asks for one email after the other.
  const wrongByStrangers = new RateLimiter(20, 7 * DAY);
  const wrongByKnown = new RateLimiter(50, DAY);

  const tooMany = (message: string, code = 'too_many_emails') => new HttpError(429, code, message);
  const mailer = () => {
    if (!app.mailer)
      throw badRequest('This server can’t send email. Sign in another way.', 'no_email');
    return app.mailer;
  };
  /** The key to count an address by, and whether it's asked from where its person has been before. */
  const askedBy = (c: Context, email: string, userId: string | null | undefined) => {
    const place = callerKey(app, c);
    const browser =
      userId && knownBrowser(app.config.sessionSecret, userId, getCookie(c, BROWSER_COOKIE));
    if (browser) return { known: true, key: `browser:${browser}` };
    const known = inUse.has(place);
    return { known, key: `email:${hashToken(email)}${known ? ` from ${place}` : ''}` };
  };

  r.openapi(
    route(ANYONE, {
      method: 'post',
      path: '/auth/login/email',
      tags: ['auth'],
      description:
        'Ask for an email with a 6-digit code and a link to sign in with. The answer is the same when no account ' +
        'has that address, or when it isn’t confirmed: then no email is sent.',
      request: bodyOf(EmailSignInRequest),
      responses: { 200: json(EmailCodeResponse), 400: errors[400], 429: errors[400] },
    }),
    async (c) => {
      onlyOwnPages(app, c);
      const mail = mailer();
      if (!asksFrom.hit(callerKey(app, c)))
        throw tooMany('Too many emails asked for from here. Wait a while and try again.');
      const { email, request } = c.req.valid('json');
      const person = await personByEmail(app, email);
      const by = askedBy(c, email, person?.id);
      if (!(by.known ? asksByKnown : asksByStrangers).hit(by.key)) {
        log.warn('email not sent: enough to this address for now');
        throw tooMany(
          'That address has been sent enough emails for now. Use the newest one, or wait a while.',
        );
      }
      const made = await makeEmailCode(app, {
        kind: 'email',
        email,
        userId: person?.id ?? null,
        request,
      });
      // Everyone has been answered by the time anything is sent, so the answer's timing says nothing either.
      if (person?.confirmed)
        later(100 + Math.random() * 900, async () => {
          if (!mail.take(by.known ? 'known' : 'stranger')) return;
          await mail.send(
            person.email,
            signInMail(app.config, {
              code: made.short,
              link: codeLink(app.config.publicUrl, made.long),
              minutes: EMAIL_CODE_MINUTES,
            }),
          );
        });
      return c.json({ request: made.request }, 200);
    },
  );

  r.openapi(
    route(ANYONE, {
      method: 'post',
      path: '/auth/login/email/code',
      tags: ['auth'],
      description:
        'Sign in with the 6-digit code from an email, and the `request` that asking for it returned.',
      request: bodyOf(EmailCodeSignInRequest),
      responses: { 200: json(AuthResponse), 400: errors[400], 429: errors[400] },
    }),
    async (c) => {
      onlyOwnPages(app, c);
      const tried = tryCode(c);
      const body = c.req.valid('json');
      const asked = await askedFor(app, body.request);
      const by = askedBy(c, asked.email, asked.userId);
      const wrong = by.known ? wrongByKnown : wrongByStrangers;
      // Counted before it's compared, so many tries at once don't slip through.
      if (!wrong.hit(by.key)) {
        log.warn('code from an email refused: too many wrong ones for this account', {
          address: clientAddress(c, app.config.trustedProxies),
        });
        throw tooMany(
          'Too many wrong codes for this address. Open the link in the email instead.',
          'too_many_failures',
        );
      }
      const device = deviceOf(c, body);
      const { token, user } = await signInWithEmailCode(app, body, device);
      wrong.undo(by.key);
      tried.right();
      log.info('signed in with a code from an email', {
        address: clientAddress(c, app.config.trustedProxies),
      });
      return c.json(signedIn(c, device, token, user), 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/auth/sign-in',
      tags: ['auth'],
      description: 'Your email address, and how signing in works on this server.',
      responses: { 200: json(SignInSettings), 401: errors[401] },
    }),
    async (c) => c.json(await signInSettings(ctxOf(c)), 200),
  );

  /** Send now, and wait for it for a while: whoever asked is looking at the screen. */
  async function sendNow(to: string, m: Mail, forOwner: boolean) {
    const mail = mailer();
    if (!mail.take('known'))
      throw tooMany('Carrel has sent enough emails for today. Try again tomorrow.');
    let timer: ReturnType<typeof setTimeout>;
    try {
      await Promise.race([
        mail.send(to, m),
        new Promise<void>((resolve) => (timer = setTimeout(resolve, PATIENCE_MS))),
      ]);
    } catch (e) {
      if (!(e instanceof MailError)) throw e;
      throw new HttpError(
        502,
        'email_failed',
        forOwner
          ? `The email couldn’t be sent. ${e.message}`
          : 'The email couldn’t be sent. Whoever runs this server can see why in Settings.',
      );
    } finally {
      clearTimeout(timer!);
    }
  }

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/auth/email',
      tags: ['auth'],
      description:
        'Send a 6-digit code to your own address, which shows that email from this server arrives, or to a new ' +
        'one, which becomes yours when the code comes back. A new one needs a sign-in from the last hour.',
      request: bodyOf(ConfirmEmailRequest),
      responses: {
        200: json(EmailCodeResponse),
        400: errors[400],
        401: errors[401],
        403: json(ApiErrorBody, 'Sign in again first'),
        429: errors[400],
        502: json(ApiErrorBody, 'The mail server didn’t take it'),
      },
    }),
    async (c) => {
      const ctx = ctxOf(c);
      const { userId, role } = ctx.viewer;
      const { email, request } = c.req.valid('json');
      mailer();
      if (
        email !== c.get('user').email.toLowerCase() &&
        !(await signedInLately(ctx, c.get('sessionId')))
      )
        throw new HttpError(
          403,
          'sign_in_again',
          'To change your address, sign out here and in again first. That shows it’s you.',
        );
      if (!asksInApp.hit(userId))
        throw tooMany('That’s enough emails for now. Use the newest one, or wait an hour.');
      const made = await makeEmailCode(app, { kind: 'address', email, userId, request });
      await sendNow(
        email,
        confirmMail(app.config, { code: made.short, minutes: EMAIL_CODE_MINUTES }),
        role === 'owner',
      );
      return c.json({ request: made.request }, 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/auth/email/confirm',
      tags: ['auth'],
      description: 'The code from that email. A new address replaces the old one, which is told.',
      request: bodyOf(ConfirmEmailCodeRequest),
      responses: { 200: json(OkResponse), 400: errors[400], 401: errors[401], 409: errors[400] },
    }),
    async (c) => {
      const { before } = await confirmEmail(ctxOf(c), c.req.valid('json'));
      if (before) {
        log.info('email address changed', { address: clientAddress(c, app.config.trustedProxies) });
        later(0, async () => {
          if (app.mailer?.take('known'))
            await app.mailer.send(before, addressChangedMail(app.config));
        });
      }
      return c.json({ ok: true as const }, 200);
    },
  );

  r.openapi(
    route(OWNER, {
      method: 'put',
      path: '/auth/passwords',
      tags: ['auth'],
      description:
        'Turn passwords off for everyone on this server, or on again. Off needs an address that is confirmed and ' +
        'that you have signed in with by email. Signed-in devices stay signed in.',
      request: bodyOf(PasswordsRequest),
      responses: { 200: json(OkResponse), 401: errors[401], 409: errors[400] },
    }),
    async (c) => {
      const { on } = c.req.valid('json');
      if (on) await passwordsOn(app);
      else await turnPasswordsOff(ctxOf(c));
      log.info(`passwords turned ${on ? 'on' : 'off'}`, {
        address: clientAddress(c, app.config.trustedProxies),
      });
      return c.json({ ok: true as const }, 200);
    },
  );

  return r;
}

/** After the answer. A failed email is already in the log, and the owner sees it in Settings. */
function later(ms: number, work: () => Promise<void>) {
  setTimeout(() => {
    work().catch((e) => {
      if (!(e instanceof MailError)) log.error('email not sent', { error: String(e) });
    });
  }, ms);
}
