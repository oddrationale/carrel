/**
 * What Carrel's emails say: plain text, and the same as simple HTML. No pictures, no fonts, nothing that is
 * fetched when an email is opened. Links are made from PUBLIC_URL, never from what a request says.
 */
import type { Config } from '../config.js';
import type { Mail } from './mail.js';

interface Letter {
  about: string;
  subject: string;
  /** Before the code */
  intro: string;
  /** To type, on a line of its own */
  code?: string;
  /** After the code: what to do with it */
  what?: string;
  /** To open: what it does, and where it is */
  link?: { label: string; url: string };
  notes: string[];
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\s*\n\s*/g, ' ');

export function compose(config: Pick<Config, 'publicUrl' | 'serverName'>, l: Letter): Mail {
  const { host } = new URL(config.publicUrl);
  const from =
    config.serverName === 'Carrel' ? `Carrel · ${host}` : `${config.serverName} · ${host}`;
  const text = [
    l.intro,
    ...(l.code ? [l.code] : []),
    ...(l.what ? [l.what] : []),
    ...(l.link ? [l.link.url] : []),
    ...l.notes,
    from,
  ].join('\n\n');
  const p = (s: string, style = '') => `<p style="margin:0 0 16px;${style}">${escape(s)}</p>`;
  const html = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark">',
    `<title>${escape(l.subject)}</title></head>`,
    '<body style="margin:0;padding:24px;font:16px/24px system-ui,sans-serif">',
    '<div style="max-width:480px;margin:0 auto">',
    p(l.intro),
    l.code ? p(l.code, 'font:600 28px/36px ui-monospace,monospace;letter-spacing:4px') : '',
    l.what ? p(l.what) : '',
    l.link
      ? `<p style="margin:0 0 16px"><a href="${escape(l.link.url)}" style="display:inline-block;padding:12px 24px;` +
        `border-radius:24px;background:#164838;color:#ffffff;text-decoration:none">${escape(l.link.label)}</a></p>`
      : '',
    ...l.notes.map((n) => p(n, 'font-size:14px;line-height:20px')),
    p(from, 'font-size:14px;line-height:20px;opacity:.7'),
    '</div></body></html>',
  ].join('\n');
  return { about: l.about, subject: l.subject, text: `${text}\n`, html };
}

type For = Pick<Config, 'publicUrl' | 'serverName'>;

// The code is in the subject too, where mail apps look for one to offer a "Copy code" button, and it keeps them
// from piling the emails into one conversation. Never anything that signs in by itself: no link, no long code.
export const signInMail = (config: For, m: { code: string; link: string; minutes: number }) =>
  compose(config, {
    about: 'sign-in',
    subject: `Your Carrel verification code: ${m.code}`,
    intro: 'Your Carrel verification code for signing in:',
    code: m.code,
    what: 'Enter it where you typed your address, or open this link and press “Sign in”:',
    link: { label: 'Sign in to Carrel', url: m.link },
    notes: [
      `Either works once, for ${m.minutes} minutes. Don’t pass them on.`,
      'If you didn’t ask for this, you don’t have to do anything.',
    ],
  });

export const confirmMail = (config: For, m: { code: string; minutes: number }) =>
  compose(config, {
    about: 'address',
    subject: `Carrel address verification code: ${m.code}`,
    intro: 'Your verification code to confirm this address for Carrel:',
    code: m.code,
    what: 'Enter it in Carrel, where you asked for this email.',
    notes: [
      `It works once, for ${m.minutes} minutes.`,
      'If you didn’t ask for this, you don’t have to do anything.',
    ],
  });

export const addressChangedMail = (config: For) =>
  compose(config, {
    about: 'address changed',
    subject: 'Your address for Carrel was changed',
    intro:
      'You now sign in to Carrel with another email address. This one doesn’t work for that any more, and gets no more email from Carrel.',
    notes: [
      'If that wasn’t you, someone else is using your account. Whoever runs the server can make you a one-time link; sign in with it, sign out your other devices and change the address back.',
    ],
  });

export const invitationMail = (config: For, m: { code: string; link: string; days: number }) =>
  compose(config, {
    about: 'invitation',
    subject: 'Your invitation to Carrel',
    intro:
      'You’re invited to Carrel, a place for your own ebooks and audiobooks. Open this link to make your account:',
    link: { label: 'Accept the invitation', url: m.link },
    notes: [
      `If the page asks for a code, it’s ${m.code}.`,
      `The invitation works once, for ${m.days} days. It’s for you alone: whoever opens it first gets the account.`,
      'If you don’t know who this is from, you don’t have to do anything.',
    ],
  });

/** To someone who is accepting an invitation, or whose address they typed */
export const invitedMail = (config: For, m: { code: string; minutes: number }) =>
  compose(config, {
    about: 'address',
    subject: `Carrel address verification code: ${m.code}`,
    intro:
      'Someone is making an account at Carrel with this address. Your verification code to confirm that it’s you:',
    code: m.code,
    what: 'Enter it on the page with your invitation.',
    notes: [
      `It works once, for ${m.minutes} minutes.`,
      'If that wasn’t you, you don’t have to do anything.',
    ],
  });

export const helpMail = (config: For) =>
  compose(config, {
    about: 'sign-in link made',
    subject: 'A sign-in link was made for your Carrel account',
    intro:
      'Whoever runs your Carrel server has made a one-time link that signs in to your account, to pass on to you. It works for a day.',
    notes: [
      'If you asked for it, everything is fine.',
      'If you didn’t, ask them about it, and look in Carrel under Settings, Devices for one that isn’t yours. You can sign it out there.',
    ],
  });
