/**
 * Signing in with a code sent by email, and the address it goes to (services/email-codes.ts).
 *
 * Anyone can ask for an email here, so there are limits: on asking from one place, on what one address gets, and
 * on what strangers can use of the server's emails for a day (services/mail.ts). Browsers an account has signed in
 * with and places where Carrel is in use are counted apart, so that a stranger can't keep its owner out.
 *
 * Wrong 6-digit codes are counted on the code they were tried for and nowhere else (five each), so nobody's
 * wrong ones stop someone else's code from working. How many can be guessed at is how many emails an address
 * can be sent: see `asksByStrangers` below.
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
import { hashToken } from '../lib/auth.js';
import { clientAddress } from '../lib/client-address.js';
import { HttpError } from '../lib/http.js';
import { knownBrowser } from '../lib/known-browser.js';
import { log } from '../lib/log.js';
import type { RecentAddresses } from '../lib/recent-addresses.js';
import type { AppCtx } from '../services/context.js';
import {
  confirmEmail,
  EMAIL_CODE_MINUTES,
  makeEmailCode,
  personByEmail,
  signInSettings,
  signInWithEmailCode,
} from '../services/email-codes.js';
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
import { later, limits, mailSender, MINUTES, tooMany } from './send-mail.js';

/** What every way to sign in goes through (auth.ts) */
export interface Helpers {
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
  // These are also what limits guessing: every email's 6-digit code takes five tries, so strangers get
  // 6 × 5 = 30 guesses a day at one address, each one in a million. A year of that, with six emails to the
  // address every day, finds a code about once in a hundred times.
  const asksByStrangers = limits(3, 15 * MINUTES, 6);
  const asksByKnown = limits(5, 15 * MINUTES, 10);
  const asksInApp = limits(5, 60 * MINUTES, 10);

  const { mailer, sendNow } = mailSender(app);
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
      operationId: 'sendSignInEmail',
      summary: 'Send a sign-in code by email',
      'x-carrel': {
        effect: 'add',
        idempotent: false,
        peopleOnly: 'Sends a code that lets someone sign in.',
      },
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
      const { email, request } = c.req.valid('json');
      const person = await personByEmail(app, email);
      const by = askedBy(c, email, person?.id);
      const returningOwner = person?.owner && by.key.startsWith('browser:');
      if (!asksFrom.hit(returningOwner ? by.key : callerKey(app, c)))
        throw tooMany('Too many emails asked for from here. Wait a while and try again.');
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
          if (!mail.take(returningOwner ? 'owner' : by.known ? 'known' : 'stranger')) return;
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
      operationId: 'signInWithEmailCode',
      summary: 'Sign in with a code sent by email',
      'x-carrel': { effect: 'add', idempotent: true, peopleOnly: 'Signs in a device.' },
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
      const device = deviceOf(c, body);
      const address = clientAddress(c, app.config.trustedProxies);
      const { token, user } = await signInWithEmailCode(app, body, device).catch((e: unknown) => {
        if (e instanceof HttpError && e.code === 'wrong_code')
          log.warn('wrong code from an email', { address });
        throw e;
      });
      tried.right();
      log.info('signed in with a code from an email', { address });
      return c.json(signedIn(c, device, token, user), 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/auth/sign-in',
      operationId: 'getSignInSettings',
      summary: 'Get the person’s email address and the server’s sign-in settings',
      'x-carrel': {
        effect: 'read',
        idempotent: true,
        peopleOnly: 'Shows account and server sign-in settings.',
      },
      tags: ['auth'],
      description: 'Your email address, and how signing in works on this server.',
      responses: { 200: json(SignInSettings), 401: errors[401] },
    }),
    async (c) => c.json(await signInSettings(ctxOf(c)), 200),
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/auth/email',
      operationId: 'sendEmailConfirmation',
      summary: 'Send a code to confirm an email address',
      'x-carrel': {
        effect: 'add',
        idempotent: false,
        peopleOnly: 'Can start a change to the person’s sign-in address.',
      },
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
      operationId: 'confirmEmailAddress',
      summary: 'Confirm an email address or make it the new sign-in address',
      'x-carrel': {
        effect: 'change',
        idempotent: true,
        peopleOnly: 'Can change the person’s sign-in address.',
      },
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
      operationId: 'setServerPasswords',
      summary: 'Turn password sign-in on or off for everyone on the server',
      'x-carrel': {
        effect: 'delete',
        idempotent: true,
        peopleOnly: 'Changes how everyone can sign in.',
      },
      tags: ['auth'],
      description:
        'Turn passwords off for everyone on this server, or on again. Off needs an address that is confirmed and ' +
        'that you have signed in with by email, and the ids of everyone who can’t sign in any more then (`leaveOut`). ' +
        'Signed-in devices stay signed in.',
      request: bodyOf(PasswordsRequest),
      responses: { 200: json(OkResponse), 401: errors[401], 409: errors[400] },
    }),
    async (c) => {
      const { on, leaveOut } = c.req.valid('json');
      if (on) await passwordsOn(app);
      else await turnPasswordsOff(ctxOf(c), leaveOut);
      log.info(`passwords turned ${on ? 'on' : 'off'}`, {
        address: clientAddress(c, app.config.trustedProxies),
      });
      return c.json({ ok: true as const }, 200);
    },
  );

  return r;
}
