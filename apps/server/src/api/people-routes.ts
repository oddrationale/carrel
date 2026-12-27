/**
 * The people on this server, for whoever runs it (services/people.ts), and accepting an invitation, for whoever
 * has one (services/invitations.ts).
 */
import {
  AcceptInvitationRequest,
  ApiErrorBody,
  AuthResponse,
  EmailCodeResponse,
  InvitationDetails,
  InvitationEmailRequest,
  InviteRequest,
  InviteResponse,
  LookAtInvitationRequest,
  OkResponse,
  OneTimeCode,
  PeopleResponse,
  SetAskCarrelAccess,
} from '@carrel/shared';
import { clientAddress } from '../lib/client-address.js';
import { log } from '../lib/log.js';
import type { AppCtx } from '../services/context.js';
import { EMAIL_CODE_MINUTES, makeEmailCode } from '../services/email-codes.js';
import {
  acceptInvitation,
  INVITATION_DAYS,
  invite,
  listInvitations,
  lookAtInvitation,
  takeBackInvitation,
} from '../services/invitations.js';
import { helpMail, invitationMail, invitedMail } from '../services/mail-texts.js';
import { bringBack, listPeople, removePerson, setAskCarrelAccess } from '../services/people.js';
import { makeHelpCode } from '../services/sign-in.js';
import { hashToken } from '../lib/auth.js';
import { onlyOwnPages } from './auth.js';
import { bodyOf, ctxOf, errors, IdParam, json, newRouter } from './common.js';
import type { Helpers } from './email-routes.js';
import { ANYONE, OWNER, route } from './needs.js';
import { okAfter, thin } from './thin.js';
import { later, limits, mailSender, MINUTES, tooMany } from './send-mail.js';

export function peopleRoutes(app: AppCtx, { tryCode, deviceOf, signedIn }: Helpers) {
  const r = newRouter();
  const { mailer, sendNow } = mailSender(app);
  const refused = { 401: errors[401], 403: json(ApiErrorBody, 'Only for whoever runs the server') };

  // -------------------------------------------------------------------------- whoever runs the server

  r.openapi(
    route(OWNER, {
      method: 'get',
      path: '/people',
      operationId: 'listPeopleAndInvitations',
      summary: 'List accounts, removed people and open invitations',
      'x-carrel': {
        effect: 'read',
        idempotent: true,
        peopleOnly: 'Shows account and invitation details for the server.',
      },
      tags: ['people'],
      description: 'Everyone with an account, the ones who were removed, and open invitations.',
      responses: { 200: json(PeopleResponse), ...refused },
    }),
    async (c) => {
      const ctx = ctxOf(c);
      const [people, invitations] = await Promise.all([listPeople(ctx), listInvitations(ctx)]);
      return c.json({ people, invitations, canSend: !!app.config.mail }, 200);
    },
  );

  thin(r, OWNER, 'put /people/{id}/ask-carrel', {
    operationId: 'setAskCarrelAccess',
    summary: 'Allow someone to turn on Ask Carrel, or end their access',
    'x-carrel': {
      effect: 'change',
      idempotent: true,
      peopleOnly: 'Only the admin can give access.',
    },
    tags: ['people'],
    request: { params: IdParam, ...bodyOf(SetAskCarrelAccess) },
    responses: { 200: json(OkResponse), ...errors },
    run: (ctx, { param, json }) => okAfter(setAskCarrelAccess(ctx, param.id, json.allowed)),
  });

  thin(r, OWNER, 'delete /people/{id}', {
    operationId: 'removePerson',
    summary: 'Remove someone’s access to this server',
    'x-carrel': {
      effect: 'delete',
      idempotent: true,
      peopleOnly: 'Takes away access to the server.',
    },
    tags: ['people'],
    description:
      'Remove someone. They are signed out at once, with their agents and links. Everything of theirs is kept for ' +
      '30 days, and after that deleted for good.',
    request: { params: IdParam },
    responses: { 200: json(OkResponse), ...refused, 404: errors[404], 409: errors[400] },
    run: (ctx, { param }) => okAfter(removePerson(ctx, param.id)),
  });

  thin(r, OWNER, 'post /people/{id}/restore', {
    operationId: 'restorePerson',
    summary: 'Give a removed person access to the server again',
    'x-carrel': {
      effect: 'change',
      idempotent: true,
      peopleOnly: 'Restores access to the server.',
    },
    tags: ['people'],
    description:
      'Bring someone back within 30 days. They find everything as it was, and sign in again.',
    request: { params: IdParam },
    responses: { 200: json(OkResponse), ...refused, 404: errors[404], 409: errors[400] },
    run: (ctx, { param }) => okAfter(bringBack(ctx, param.id)),
  });

  r.openapi(
    route(OWNER, {
      method: 'post',
      path: '/people/{id}/sign-in-link',
      operationId: 'createPersonSignInLink',
      summary: 'Make a one-time sign-in link for another person',
      'x-carrel': {
        effect: 'add',
        idempotent: false,
        peopleOnly: 'Makes a link that can sign in as someone else.',
      },
      tags: ['people'],
      description:
        'A one-time code with which someone else signs in, and can choose a new password. It works for a day. They ' +
        'are told that it was made: in Carrel on each of their devices, and by email when their address is confirmed.',
      request: { params: IdParam },
      responses: { 200: json(OneTimeCode), 400: errors[400], ...refused, 404: errors[404] },
    }),
    async (c) => {
      const { made, email } = await makeHelpCode(ctxOf(c), c.req.valid('param').id);
      log.info('a sign-in link was made for someone', { person: c.req.valid('param').id });
      if (email)
        later(0, async () => {
          if (app.mailer?.take('known')) await app.mailer.send(email, helpMail(app.config));
        });
      return c.json(made, 200);
    },
  );

  r.openapi(
    route(OWNER, {
      method: 'post',
      path: '/invitations',
      operationId: 'createInvitation',
      summary: 'Make or resend an invitation to the server',
      'x-carrel': {
        effect: 'add',
        idempotent: false,
        peopleOnly: 'Invites someone to the server.',
      },
      tags: ['people'],
      description:
        'Invite someone, who gets an account with a library of their own by accepting. The answer has a code and ' +
        'a link to pass on, once; with `send` they are sent to the address instead.',
      request: bodyOf(InviteRequest),
      responses: {
        200: json(InviteResponse),
        400: errors[400],
        ...refused,
        409: errors[400],
        429: errors[400],
        502: json(ApiErrorBody, 'The mail server didn’t take it'),
      },
    }),
    async (c) => {
      const ctx = ctxOf(c);
      const body = c.req.valid('json');
      if (body.send) mailer();
      const { invitation, code } = await invite(ctx, body);
      if (!body.send) return c.json({ invitation, code }, 200);
      try {
        await sendNow(
          invitation.email!,
          invitationMail(app.config, { ...code, days: INVITATION_DAYS }),
          true,
        );
      } catch (e) {
        await takeBackInvitation(ctx, invitation.id).catch(() => {});
        throw e;
      }
      return c.json({ invitation }, 200);
    },
  );

  thin(r, OWNER, 'delete /invitations/{id}', {
    operationId: 'withdrawInvitation',
    summary: 'Withdraw an invitation to the server',
    'x-carrel': {
      effect: 'delete',
      idempotent: true,
      peopleOnly: 'Ends an invitation’s access.',
    },
    tags: ['people'],
    description: 'Take an invitation back: its code and link stop working.',
    request: { params: IdParam },
    responses: { 200: json(OkResponse), ...refused, 404: errors[404] },
    run: (ctx, { param }) => okAfter(takeBackInvitation(ctx, param.id)),
  });

  // -------------------------------------------------------------------------- whoever was invited

  // Someone with an invitation can have Carrel email any address, so not many, and few to one address. (Its
  // 6-digit codes only confirm an address for that invitation: guessing one gets nobody into an account.)
  const byInvitation = limits(5, 60 * MINUTES, 10);
  const toAddress = limits(3, 15 * MINUTES, 6);

  r.openapi(
    route(ANYONE, {
      method: 'post',
      path: '/auth/invitation',
      operationId: 'getInvitation',
      summary: 'Look up what an invitation asks for',
      'x-carrel': {
        effect: 'read',
        idempotent: true,
        peopleOnly: 'Starts the invitation sign-in process.',
      },
      tags: ['auth'],
      description: 'What an invitation asks for. This doesn’t use it.',
      request: bodyOf(LookAtInvitationRequest),
      responses: { 200: json(InvitationDetails), 400: errors[400], 429: errors[400] },
    }),
    async (c) => {
      onlyOwnPages(app, c);
      const tried = tryCode(c);
      const { id: _, ...details } = await lookAtInvitation(app, c.req.valid('json').code);
      tried.right();
      return c.json(details, 200);
    },
  );

  r.openapi(
    route(ANYONE, {
      method: 'post',
      path: '/auth/invitation/email',
      operationId: 'sendInvitationEmailCode',
      summary: 'Send a code to confirm the email address for an invitation',
      'x-carrel': {
        effect: 'add',
        idempotent: false,
        peopleOnly: 'Verifies an address before giving someone access.',
      },
      tags: ['auth'],
      description:
        'Send a 6-digit code to the address someone with an invitation wants to use. The answer is the same when ' +
        'that address has an account here: accepting then says so, to whoever has the code.',
      request: bodyOf(InvitationEmailRequest),
      responses: {
        200: json(EmailCodeResponse),
        400: errors[400],
        429: errors[400],
        502: json(ApiErrorBody, 'The mail server didn’t take it'),
      },
    }),
    async (c) => {
      onlyOwnPages(app, c);
      const tried = tryCode(c);
      const { code, email, request } = c.req.valid('json');
      const { id } = await lookAtInvitation(app, code);
      tried.right();
      mailer();
      if (!byInvitation.hit(id) || !toAddress.hit(hashToken(email)))
        throw tooMany('Too many emails. Use the latest code or try again later.');
      const made = await makeEmailCode(app, { kind: 'invited', email, request });
      await sendNow(
        email,
        invitedMail(app.config, { code: made.short, minutes: EMAIL_CODE_MINUTES }),
        false,
      );
      return c.json({ request: made.request }, 200);
    },
  );

  r.openapi(
    route(ANYONE, {
      method: 'post',
      path: '/auth/invitation/accept',
      operationId: 'acceptInvitation',
      summary: 'Accept an invitation, create an account and sign in',
      'x-carrel': {
        effect: 'add',
        idempotent: true,
        peopleOnly: 'Creates an account and signs in a device.',
      },
      tags: ['auth'],
      description:
        'Make the account an invitation is for, and sign this device in to it. That uses the invitation. When ' +
        'passwords work a `password` is needed, and otherwise none is taken; an address other than the ' +
        'invitation’s needs an `emailCode`.',
      request: bodyOf(AcceptInvitationRequest),
      responses: {
        200: json(AuthResponse),
        400: errors[400],
        403: json(ApiErrorBody, 'Passwords are turned off'),
        409: errors[400],
        429: errors[400],
      },
    }),
    async (c) => {
      onlyOwnPages(app, c);
      const tried = tryCode(c);
      const body = c.req.valid('json');
      const device = deviceOf(c, body);
      const { token, user } = await acceptInvitation(app, body, device);
      tried.right();
      log.info('an invitation was accepted', {
        address: clientAddress(c, app.config.trustedProxies),
      });
      return c.json(signedIn(c, device, token, user), 200);
    },
  );

  return r;
}
