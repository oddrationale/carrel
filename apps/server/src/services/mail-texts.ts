/**
 * What Carrel's emails say: plain text, and the same as simple HTML. No pictures, no fonts, nothing that is
 * fetched when an email is opened. Links are made from PUBLIC_URL, never from what a request says.
 */
import type { Config } from '../config.js';
import { plain, wholeInQuotes } from '../lib/names.js';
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
    intro: 'Your verification code to sign in to Carrel:',
    code: m.code,
    what: 'Enter this code in Carrel, or use this link to sign in:',
    link: { label: 'Sign in to Carrel', url: m.link },
    notes: [
      `The code and the link work once, for ${m.minutes} minutes. Don’t share them.`,
      'If you didn’t ask for this, ignore this email.',
    ],
  });

export const confirmMail = (config: For, m: { code: string; minutes: number }) =>
  compose(config, {
    about: 'address',
    subject: `Carrel address verification code: ${m.code}`,
    intro: 'Your verification code to confirm your email address:',
    code: m.code,
    what: 'Enter this code in Carrel.',
    notes: [
      `The code works once, for ${m.minutes} minutes.`,
      'If you didn’t ask for this, ignore this email.',
    ],
  });

export const addressChangedMail = (config: For) =>
  compose(config, {
    about: 'address changed',
    subject: 'Your Carrel email address was changed',
    intro:
      'You now sign in to Carrel with another email address. You can’t sign in with this one any more.',
    notes: [
      'If you didn’t change it, someone else is using your account. Ask your admin for a sign-in link. Then sign out your other devices and change the address back.',
    ],
  });

export const invitationMail = (config: For, m: { code: string; link: string; days: number }) =>
  compose(config, {
    about: 'invitation',
    subject: 'Your invitation to Carrel',
    intro:
      'You’re invited to Carrel, a library for ebooks and audiobooks. Open this link to create your account:',
    link: { label: 'Accept invitation', url: m.link },
    notes: [
      `If the page asks for a code, enter ${m.code}.`,
      `The invitation works once, for ${m.days} days. Don’t share it.`,
      'If you didn’t expect this, ignore this email.',
    ],
  });

/** To someone who is accepting an invitation, or whose address they typed */
export const invitedMail = (config: For, m: { code: string; minutes: number }) =>
  compose(config, {
    about: 'address',
    subject: `Carrel address verification code: ${m.code}`,
    intro: 'Your verification code to create a Carrel account with this address:',
    code: m.code,
    what: 'Enter this code on the invitation page.',
    notes: [
      `The code works once, for ${m.minutes} minutes.`,
      'If you didn’t ask for this, ignore this email.',
    ],
  });

export const helpMail = (config: For) =>
  compose(config, {
    about: 'sign-in link made',
    subject: 'New sign-in link for your Carrel account',
    intro:
      'Your admin created a link that signs in to your Carrel account. It works once, for 24 hours.',
    notes: [
      'If you didn’t ask for it, tell your admin and check your devices in Settings → Devices and password.',
    ],
  });

/** To whoever runs the server, about a problem report. The screenshot stays on the server. */
export const reportMail = (config: For, m: { name: string; text: string }) =>
  compose(config, {
    about: 'problem report',
    subject: `Carrel: ${plain(m.name)} reported a problem`,
    intro: `${plain(m.name)} reported a problem:`,
    // (Marked as theirs, so that it can't pass for Carrel's own words.)
    what: `“${wholeInQuotes(m.text)}”`,
    link: { label: 'Open reports', url: `${config.publicUrl}/settings/reports` },
    notes: [],
  });
