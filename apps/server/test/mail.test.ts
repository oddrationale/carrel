/** Sending email: the settings, encryption, and mail servers that are slow, broken or unwilling. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { loadConfig, mailFromEnv } from '../src/config.js';
import { Mailer, MOST_A_DAY, MOST_FOR_STRANGERS, FOR_OWNER } from '../src/services/mail.js';
import {
  compose,
  confirmMail,
  invitationMail,
  invitedMail,
  signInMail,
} from '../src/services/mail-texts.js';
import { FakeMail, headerOf, htmlOf, textOf, type Mode } from './fake-mail.js';

const good = {
  SMTP_HOST: 'smtp.example.com',
  SMTP_USER: 'someone',
  SMTP_PASSWORD: 'the-mail-password',
  MAIL_FROM: 'Carrel <carrel@example.com>',
};

describe('the settings', () => {
  it('may be left out altogether, also when they are there but empty', () => {
    expect(mailFromEnv({})).toEqual({});
    const empty = {
      SMTP_HOST: '',
      SMTP_PORT: '',
      SMTP_USER: ' ',
      SMTP_PASSWORD: '',
      MAIL_FROM: '',
    };
    expect(mailFromEnv(empty)).toEqual({});
    expect(mailFromEnv({ SMTP_PORT: '587' })).toEqual({});
  });

  it('make a mailer', () => {
    expect(mailFromEnv(good)).toEqual({
      mail: {
        host: 'smtp.example.com',
        port: 587,
        auth: { user: 'someone', pass: 'the-mail-password' },
        from: { name: 'Carrel', address: 'carrel@example.com' },
      },
    });
    expect(mailFromEnv({ ...good, SMTP_PORT: '465' }).mail?.port).toBe(465);
    expect(mailFromEnv({ SMTP_HOST: 'localhost', MAIL_FROM: 'a@example.com' }).mail).toEqual({
      host: 'localhost',
      port: 587,
      from: { name: 'Carrel', address: 'a@example.com' },
    });
    for (const [from, name] of [
      ['"Our books" <a@example.com>', 'Our books'],
      ['"Carrel <a@example.com>"', 'Carrel'],
      ['a@example.com', 'Carrel'],
      ['<a@example.com>', 'Carrel'],
      ["'a@example.com'", 'Carrel'],
    ])
      expect(mailFromEnv({ ...good, MAIL_FROM: from }).mail?.from, from).toEqual({
        name,
        address: 'a@example.com',
      });
  });

  it('say what is missing or wrong, by name and never with a value, and don’t stop the server', () => {
    const wrong: [Record<string, string>, string][] = [
      [{ ...good, SMTP_HOST: '' }, 'SMTP_HOST is missing'],
      [{ ...good, MAIL_FROM: '' }, 'MAIL_FROM is missing'],
      [{ ...good, SMTP_PASSWORD: '' }, 'SMTP_PASSWORD is missing'],
      [{ ...good, SMTP_USER: '' }, 'SMTP_USER is missing'],
      [{ SMTP_PASSWORD: 'secret-1' }, 'SMTP_HOST and MAIL_FROM and SMTP_USER are missing'],
      [{ ...good, SMTP_HOST: 'smtps://secret-1:465' }, 'SMTP_HOST'],
      [{ ...good, SMTP_HOST: 'secret-1:465' }, 'SMTP_HOST'],
      [{ ...good, SMTP_PORT: 'secret-1' }, 'SMTP_PORT'],
      [{ ...good, SMTP_PORT: '0' }, 'SMTP_PORT'],
      [{ ...good, SMTP_PORT: '70000' }, 'SMTP_PORT'],
      [{ ...good, MAIL_FROM: 'secret-1' }, 'MAIL_FROM'],
      [{ ...good, MAIL_FROM: 'a <a@example.com>, b <secret-1@example.com>' }, 'MAIL_FROM'],
      [{ ...good, MAIL_FROM: 'a\r\nBcc: secret-1@example.com <a@example.com' }, 'MAIL_FROM'],
    ];
    for (const [env, says] of wrong) {
      const config = loadConfig(env);
      expect(config.mail, says).toBeUndefined();
      expect(config.mailProblem).toContain(says);
      expect(config.mailProblem).not.toMatch(/secret-1|the-mail-password|someone/);
    }
  });
});

describe('an email', () => {
  const config = { publicUrl: 'https://books.example.com', serverName: 'Carrel' };
  it('is plain text and the same as HTML, with nothing to fetch', () => {
    const mail = signInMail(config, {
      code: '012345',
      link: 'https://books.example.com/code#ABCD-EFGH-JKMN',
      minutes: 15,
    });
    expect(mail.subject).toBe('Your Carrel verification code: 012345');
    expect(mail.text).toMatch(/^012345$/m);
    expect(mail.text).toMatch(/^https:\/\/books\.example\.com\/code#ABCD-EFGH-JKMN$/m);
    expect(mail.html).toContain('href="https://books.example.com/code#ABCD-EFGH-JKMN"');
    expect(mail.html).not.toMatch(/<img|<link|<script|url\(|src=|@import/i);
    // The only address in it is the button's.
    expect(mail.html.match(/https?:/g)).toHaveLength(1);
  });
  it('has the code in the subject and at the top, and nothing else that signs in', () => {
    const link = 'https://books.example.com/code#ABCD-EFGH-JKMN';
    for (const mail of [
      signInMail(config, { code: '012345', link, minutes: 15 }),
      confirmMail(config, { code: '012345', minutes: 15 }),
      invitedMail(config, { code: '012345', minutes: 15 }),
    ]) {
      expect(mail.subject).toMatch(/verification code: 012345$/);
      expect(mail.subject).not.toMatch(/https?:|#|[A-Z0-9]{4}-[A-Z0-9]{4}/);
      expect(mail.text.split('\n\n').slice(0, 2)).toEqual([
        expect.stringContaining('verification code'),
        '012345',
      ]);
      expect(mail.html).toContain('>012345</p>');
    }
    const invitation = invitationMail(config, { code: 'ABCD-EFGH-JKMN', link, days: 7 });
    expect(invitation.subject).not.toMatch(/https?:|#|[A-Z0-9]{4}-[A-Z0-9]{4}/);
  });
  it('shows text as text', () => {
    const mail = compose(
      { ...config, serverName: '<b>Ours</b> & "theirs"\n' },
      { about: 'x', subject: 'x', intro: '<i>', notes: [] },
    );
    expect(mail.html).not.toMatch(/<b>|<i>/);
    expect(mail.text).toContain('<i>');
    // Also where a link goes.
    const linked = compose(config, {
      about: 'x',
      subject: 'x',
      intro: 'x',
      link: { label: '<u>', url: 'https://books.example.com/code#"><u>' },
      notes: [],
    });
    expect(linked.html).not.toMatch(/<u>|#">/);
    expect(linked.html.match(/<a /g)).toHaveLength(1);
  });
});

describe('sending', () => {
  const server = new FakeMail();
  // A subject with a code in it, like the real ones: it may be in no log and no error either.
  const subject = 'Your Carrel verification code: 123456';
  const mail = { about: 'test', subject, text: 'The code\n\n123456\n', html: '<p>Hi</p>' };
  let printed = '';
  beforeAll(() => server.start());
  afterAll(() => server.stop());
  beforeEach(() => {
    server.reset();
    printed = '';
    vi.restoreAllMocks();
    for (const to of ['log', 'warn', 'error', 'info'] as const)
      vi.spyOn(console, to).mockImplementation((...a) => void (printed += a.join(' ')));
    for (const to of [process.stdout, process.stderr])
      vi.spyOn(to, 'write').mockImplementation((s) => ((printed += String(s)), true));
  });
  const send = (config = {}, to = 'reader@example.com') => {
    const mailer = new Mailer(server.config({ timeoutMs: 400, ...config }));
    return { mailer, sent: mailer.send(to, mail) };
  };

  it('goes over an encrypted connection, to one address, from the server’s', async () => {
    const { mailer, sent } = send();
    await sent;
    const got = await server.next();
    expect(got).toMatchObject({
      encrypted: true,
      from: 'carrel@example.com',
      to: ['reader@example.com'],
    });
    expect(textOf(got)).toBe('The code\n\n123456\n');
    expect(htmlOf(got)).toContain('<p>Hi</p>');
    expect(headerOf(got, 'Subject')).toBe(subject);
    expect(headerOf(got, 'From')).toBe('Carrel <carrel@example.com>');
    expect(headerOf(got, 'Auto-Submitted')).toBe('auto-generated');
    expect(server.lines.find((l) => l.startsWith('AUTH'))).toBeTruthy();
    expect(mailer.problem).toBeUndefined();
    expect(printed).toContain('email sent');
    expect(printed).not.toMatch(/123456|reader@/);
  });

  it('never without encryption, or to a server with another certificate', async () => {
    server.reset({ startTls: false });
    await expect(send().sent).rejects.toThrow('no encryption or a wrong certificate');
    server.reset({ answer: { STARTTLS: '454 Not now' } });
    await expect(send().sent).rejects.toThrow('no encryption or a wrong certificate');
    server.reset();
    await expect(send({ ca: undefined }).sent).rejects.toThrow(
      'no encryption or a wrong certificate',
    );
    // Nothing that counts was said.
    expect(server.lines.join('\n')).not.toMatch(/AUTH|MAIL|the-mail-password/);
    expect(server.received).toEqual([]);
  });

  it('may do without encryption on the same machine, for development', async () => {
    server.reset({ startTls: false });
    await send({ host: '127.0.0.1', auth: undefined }).sent;
    expect((await server.next()).encrypted).toBe(false);
  });

  it('says what to look at when it fails, and nothing of what the mail server said', async () => {
    const leak = 'echo 123456 the-mail-password reader@example.com';
    const cases: [string, Mode, RegExp][] = [
      ['wrong password', { answer: { AUTH: `535 ${leak}` } }, /SMTP_USER and SMTP_PASSWORD/],
      ['sender', { answer: { 'MAIL FROM': `550 ${leak}` } }, /MAIL_FROM/],
      ['recipient', { answer: { 'RCPT TO': `550 ${leak}` } }, /recipient’s address \(550\)/],
      ['too many', { answer: { DATA: `451 ${leak}` } }, /MAIL_FROM.*limits/],
      ['refused at the end', { answer: { END: `554 ${leak}` } }, /refused the email \(554\)/],
      ['silent', { silent: true }, /didn’t answer/],
      ['hangs while encrypting', { hangAt: 'TLS' }, /didn’t answer/],
      ['hangs', { hangAt: 'MAIL FROM' }, /didn’t answer/],
      ['hangs at the end', { hangAt: 'END' }, /didn’t answer/],
      ['drops', { dropAt: 'RCPT TO' }, /didn’t (answer|take)/],
      ['drops at the end', { dropAt: 'END' }, /didn’t (answer|take)/],
      ['nonsense', { answer: { EHLO: `hello? ${leak}` } }, /mail server/],
    ];
    for (const [name, mode, says] of cases) {
      server.reset(mode);
      printed = '';
      const started = Date.now();
      const { mailer, sent } = send();
      const e = await sent.then(
        () => null,
        (x: Error) => x,
      );
      expect(e?.message, name).toMatch(says);
      expect(mailer.problem, name).toBe(e?.message);
      expect(Date.now() - started, name).toBeLessThan(3000);
      expect(printed, name).toContain('email not sent');
      expect(printed + e?.message + e?.stack + JSON.stringify(e), name).not.toMatch(
        /123456|the-mail-password|reader@/,
      );
      expect(server.received, name).toEqual([]);
      // The next one that goes through clears it.
      server.reset();
      await mailer.send('reader@example.com', mail);
      expect(mailer.problem, name).toBeUndefined();
    }
  });

  it('gives up on a server that answers, but always too slowly to finish', async () => {
    // Each answer is in time; all together would take much longer than there is patience for.
    server.reset({ delayMs: 300 });
    await expect(send().sent).rejects.toThrow('didn’t answer');
    expect(server.received).toEqual([]);
  });

  it('says so when there is nothing at that address', async () => {
    await expect(send({ port: 1 }).sent).rejects.toThrow('didn’t answer');
    await expect(send({ host: 'mail.invalid' }).sent).rejects.toThrow(/SMTP_HOST/);
  });

  it('takes only one plain address', async () => {
    for (const to of [
      'a@example.com, b@example.com',
      'a@example.com\r\nBcc: b@example.com',
      'a@example.com>\r\nRCPT TO:<b@example.com',
      'x <b@example.com>',
    ]) {
      server.reset();
      await send({}, to).sent.catch(() => {});
      expect(server.lines.join('\n'), to).not.toMatch(/^(RCPT TO:<b@example\.com>|Bcc)/m);
      for (const m of server.received) expect(m.to).toHaveLength(1);
    }
  });

  it('sends nothing to an address that could be read as two different ones', async () => {
    // Whatever the mail library makes of these, it is never asked: Carrel takes plain addresses only.
    for (const to of [
      'a@example.net@example.com',
      'a@example.net @example.com',
      '<a@example.net(@example.com',
      'a@example.net(x)@example.com',
      'a@example.net\u00a0.example.com',
      'a . b@example.com',
      '""@example.net@example.com',
      '"a@example.net"@example.com',
      'a@example.net <b@example.com>',
      'a@example.net;b@example.com',
      'a@[127.0.0.1]',
    ]) {
      server.reset();
      await expect(send({}, to).sent, to).rejects.toThrow('Enter a valid email address.');
      expect(server.connections, to).toBe(0);
    }
  });

  it('stops at a number a day, and lets strangers use only a part of that', () => {
    const mailer = new Mailer(server.config());
    const take = (who: 'known' | 'stranger' | 'owner', n: number) =>
      Array.from({ length: n }, () => mailer.take(who)).filter(Boolean).length;
    expect(take('stranger', 200)).toBe(MOST_FOR_STRANGERS);
    expect(take('known', 200)).toBe(MOST_A_DAY - MOST_FOR_STRANGERS - FOR_OWNER);
    expect(take('owner', 200)).toBe(FOR_OWNER);
    expect(MOST_A_DAY).toBeLessThan(100);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 3600_000 + 1);
    expect(take('known', 1)).toBe(1);
  });
});
