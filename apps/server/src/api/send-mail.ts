/** What routes that send email share: the limits on asking, and sending while someone waits for it or after the answer. */
import { RateLimiter } from '../lib/auth.js';
import { badRequest, HttpError } from '../lib/http.js';
import { log } from '../lib/log.js';
import type { AppCtx } from '../services/context.js';
import { MailError, type Mail } from '../services/mail.js';

export const MINUTES = 60_000;
const DAY = 24 * 60 * MINUTES;
/** How long someone who asks for an email in the app waits for the mail server's answer. */
const PATIENCE_MS = 10_000;

/** A few in a short time, and more in a day. What the first refuses doesn't count for the second. */
export const limits = (few: number, windowMs: number, inADay: number) => {
  const all = [new RateLimiter(few, windowMs), new RateLimiter(inADay, DAY)];
  return { hit: (key: string) => all.every((l) => l.hit(key)) };
};

export const tooMany = (message: string) => new HttpError(429, 'too_many_emails', message);

export function mailSender(app: AppCtx) {
  const mailer = () => {
    if (!app.mailer)
      throw badRequest('This server can’t send email. Sign in another way.', 'no_email');
    return app.mailer;
  };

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

  return { mailer, sendNow };
}

/** After the answer. A failed email is already in the log, and the owner sees it in Settings. */
export function later(ms: number, work: () => Promise<void>) {
  setTimeout(() => {
    work().catch((e) => {
      if (!(e instanceof MailError)) log.error('email not sent', { error: String(e) });
    });
  }, ms);
}
