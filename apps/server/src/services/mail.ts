/**
 * Sending email over SMTP, when it's set up (`mailFromEnv` in config.ts).
 *
 * The connection is always encrypted and the server's certificate checked, except to this machine itself. An
 * email holds a code, so nothing of it is ever logged, and neither is what the mail server answers: it may repeat
 * the code, the address or the password. The log and the owner get the kind of error and what to look at.
 */
import nodemailer, { type NodemailerError } from 'nodemailer';
import { EmailAddress } from '@carrel/shared';
import type { MailConfig } from '../config.js';
import { RateLimiter } from '../lib/auth.js';
import { log } from '../lib/log.js';

export interface Mail {
  /** For the log, e.g. "sign-in" */
  about: string;
  subject: string;
  text: string;
  html: string;
}

const DAY = 24 * 3600_000;
/** Emails in 24 hours. Small free plans have 100. */
export const MOST_A_DAY = 90;
/** Keep a few for signing in from a browser the server owner has used before. */
export const FOR_OWNER = 5;
/** How many of those can come from strangers: what anyone may ask for from anywhere. */
export const MOST_FOR_STRANGERS = 50;

export class MailError extends Error {}

export class Mailer {
  /** What was wrong with the last email, until one goes through again. For the owner. */
  problem: string | undefined;
  private all = new RateLimiter(MOST_A_DAY, DAY);
  private ordinary = new RateLimiter(MOST_A_DAY - FOR_OWNER, DAY);
  private strangers = new RateLimiter(MOST_FOR_STRANGERS, DAY);

  constructor(private config: MailConfig) {}

  /** Count an email about to be sent. False when today's are used up. */
  take(who: 'known' | 'stranger' | 'owner'): boolean {
    const ok =
      (who !== 'stranger' || this.strangers.hit('')) &&
      (who === 'owner' || this.ordinary.hit('')) &&
      this.all.hit('');
    if (!ok) log.warn('email not sent: enough for 24 hours', { who });
    return ok;
  }

  /** Send to one address, which must be a plain one. Throws a MailError that says what to look at. */
  async send(to: string, mail: Mail): Promise<void> {
    if (EmailAddress.safeParse(to).data !== to.toLowerCase())
      throw new MailError('That isn’t an email address.');
    const { host, port, auth, from, ca, timeoutMs = 20_000 } = this.config;
    const here = ['localhost', '127.0.0.1', '::1'].includes(host);
    const transport = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      requireTLS: !here,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2', ...(ca ? { ca } : {}) },
      ...(auth ? { auth } : {}),
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
      dnsTimeout: timeoutMs,
      allowInternalNetworkInterfaces: true,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    try {
      await transport.sendMail({
        from,
        to: { name: '', address: to },
        envelope: { from: from.address, to: [to] },
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        // So that nobody's "I'm on holiday" comes back.
        headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
        // Also for a server that answers, but never finishes.
        signal: AbortSignal.timeout(timeoutMs * 2),
      });
      this.problem = undefined;
      log.info('email sent', { about: mail.about });
    } catch (e) {
      const { code, command, responseCode } = e as NodemailerError;
      log.warn('email not sent', {
        about: mail.about,
        code: String(code),
        ...(command ? { command } : {}),
        ...(responseCode ? { status: responseCode } : {}),
      });
      this.problem = whatToLookAt(e as NodemailerError);
      throw new MailError(this.problem);
    }
  }
}

function whatToLookAt(e: NodemailerError): string {
  const status = e.responseCode ? ` (${e.responseCode})` : '';
  const silent =
    'The mail server didn’t answer. Check SMTP_HOST and SMTP_PORT; some hosts block sending email.';
  // (Also while it was still agreeing on the encryption: that says nothing against its certificate.)
  if (['ETIMEDOUT', 'EABORT'].includes(e.code ?? '')) return silent;
  const tls = /certificate|self.signed|altname|\btls\b|\bssl\b/i.test(e.message);
  if (e.code === 'EAUTH' || e.code === 'ENOAUTH')
    return `The mail server didn’t accept the sign-in${status}. Check SMTP_USER and SMTP_PASSWORD.`;
  if (e.code === 'ETLS' || (tls && !e.responseCode))
    return 'There is no safe connection to the mail server: it has no encryption, or its certificate doesn’t fit. Check SMTP_HOST and SMTP_PORT (465 or 587).';
  if (e.command === 'RCPT TO')
    return `The mail server didn’t accept the address it should go to${status}.`;
  if (e.responseCode && ['MAIL FROM', 'DATA'].includes(e.command ?? ''))
    return `The mail server didn’t take the email${status}. Check that MAIL_FROM is an address your provider lets you send from, and that you’re within its limits.`;
  if (e.code === 'EDNS') return 'The mail server wasn’t found. Check SMTP_HOST.';
  if (['ECONNECTION', 'ESOCKET'].includes(e.code ?? '')) return silent;
  return `The mail server didn’t take the email${status}.`;
}
