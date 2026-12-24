/**
 * A mail server for tests, in this process. It keeps what it gets, and can be slow, broken or unwilling.
 * It answers at 0.0.0.0, which is this machine but not one of the names that Carrel lets go without encryption.
 */
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { createSecureContext, TLSSocket } from 'node:tls';
import type { MailConfig } from '../src/config.js';

export interface Received {
  from: string;
  to: string[];
  /** Everything after DATA, with its headers */
  raw: string;
  /** Came over an encrypted connection */
  encrypted: boolean;
}

/**
 * A key and a certificate of its own, for 0.0.0.0 and localhost, made anew each time the tests run and never
 * written anywhere: no key is kept in the repository. Node makes keys but not certificates, so this writes one
 * out by hand (X.509, DER).
 */
function selfSigned(): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const der = (tag: number, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    const length =
      body.length < 128
        ? [body.length]
        : body.length < 256
          ? [0x81, body.length]
          : [0x82, body.length >> 8, body.length & 255];
    return Buffer.concat([Buffer.from([tag, ...length]), body]);
  };
  const seq = (...parts: Buffer[]) => der(0x30, ...parts);
  const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
  const ecdsaSha256 = seq(oid('2a8648ce3d040302'));
  const name = seq(
    der(0x31, seq(oid('550403'), der(0x0c, Buffer.from('Carrel test mail server')))),
  );
  const time = (ms: number) =>
    der(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/\D/g, '').slice(2, 14)}Z`));
  const day = 24 * 3600_000;
  const extension = (id: string, value: Buffer) => seq(oid(id), der(0x04, value));
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    ecdsaSha256,
    name,
    seq(time(Date.now() - day), time(Date.now() + day)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(
      0xa3,
      seq(
        // Its names: the address 0.0.0.0, and localhost.
        extension('551d11', seq(der(0x87, Buffer.alloc(4)), der(0x82, Buffer.from('localhost')))),
        // And it vouches for itself.
        extension('551d13', seq(der(0x01, Buffer.from([0xff])))),
      ),
    ),
  );
  const signature = der(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey));
  const pem = seq(tbs, ecdsaSha256, signature)
    .toString('base64')
    .match(/.{1,64}/g)!;
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${pem.join('\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}
const { cert: CERT, key: KEY } = selfSigned();

export interface Mode {
  /** Offer STARTTLS (default), or don't */
  startTls?: boolean;
  /** Accept, and never say a word */
  silent?: boolean;
  /** Say hello and then hang at this command (`TLS`: after agreeing to encrypt) */
  hangAt?: string;
  /** Close the connection at this command */
  dropAt?: string;
  /** Answer this command with a line instead */
  answer?: Record<string, string>;
  /** Before each answer */
  delayMs?: number;
}

export class FakeMail {
  received: Received[] = [];
  /** Every line a client sent, except the emails */
  lines: string[] = [];
  mode: Mode = {};
  connections = 0;
  private open = new Set<Socket>();
  private server: Server = createServer((s) => this.talk(s));

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '0.0.0.0', resolve));
    return this;
  }
  stop() {
    for (const s of this.open) s.destroy();
    this.server.close();
  }
  reset(mode: Mode = {}) {
    this.mode = mode;
    this.received = [];
    this.lines = [];
    this.connections = 0;
  }
  config(more: Partial<MailConfig> = {}): MailConfig {
    return {
      host: '0.0.0.0',
      port: (this.server.address() as AddressInfo).port,
      auth: { user: 'carrel', pass: 'the-mail-password' },
      from: { name: 'Carrel', address: 'carrel@example.com' },
      ca: CERT,
      ...more,
    };
  }

  /** The next email, once it's there */
  async next(n = 1): Promise<Received> {
    const until = Date.now() + 5000;
    while (this.received.length < n) {
      if (Date.now() > until) throw new Error(`No email number ${n} came.`);
      await new Promise((r) => setTimeout(r, 10));
    }
    return this.received[n - 1]!;
  }

  private talk(raw: Socket) {
    this.connections++;
    this.open.add(raw);
    raw.on('close', () => this.open.delete(raw)).on('error', () => {});
    if (!this.mode.silent) raw.write('220 mail.example.com ESMTP\r\n');
    this.listen(raw, false);
  }

  private listen(socket: Socket, encrypted: boolean) {
    let buffer = '';
    let mail: Received | null = null;
    let data = false;
    let login = 0;
    const say = async (command: string, line: string) => {
      if (this.mode.delayMs) await new Promise((r) => setTimeout(r, this.mode.delayMs));
      socket.write(`${this.mode.answer?.[command] ?? line}\r\n`);
    };
    const onLine = (line: string) => {
      this.lines.push(line);
      const command = /^(MAIL FROM|RCPT TO|[A-Z]+)/i.exec(line)?.[0].toUpperCase() ?? line;
      if (this.mode.silent || this.mode.hangAt === command) return;
      if (this.mode.dropAt === command) return void socket.destroy();
      if (login) {
        if (login++ === 1) return void say('', '334 UGFzc3dvcmQ6');
        login = 0;
        return void say('AUTH', '235 Welcome');
      }
      if (command === 'EHLO')
        return void say(
          'EHLO',
          [
            '250-mail.example.com',
            ...(encrypted || this.mode.startTls === false ? [] : ['250-STARTTLS']),
            '250-AUTH PLAIN LOGIN',
            '250 8BITMIME',
          ].join('\r\n'),
        );
      if (command === 'STARTTLS' && this.mode.startTls === false)
        return void say(command, '502 No such command');
      if (command === 'STARTTLS') {
        socket.removeAllListeners('data');
        const answer = this.mode.answer?.STARTTLS;
        socket.write(`${answer ?? '220 Go'}\r\n`);
        if (answer) return this.listen(socket, false);
        if (this.mode.hangAt === 'TLS') return;
        const tls = new TLSSocket(socket, {
          isServer: true,
          secureContext: createSecureContext({ cert: CERT, key: KEY }),
        });
        tls.on('error', () => {});
        return this.listen(tls, true);
      }
      if (command === 'AUTH') {
        if (/^AUTH LOGIN$/i.test(line)) {
          login = 1;
          return void say('', '334 VXNlcm5hbWU6');
        }
        return void say('AUTH', '235 Welcome');
      }
      if (command === 'MAIL FROM') {
        mail = { from: /<(.*)>/.exec(line)![1]!, to: [], raw: '', encrypted };
        return void say(command, '250 OK');
      }
      if (command === 'RCPT TO') {
        mail!.to.push(/<(.*)>/.exec(line)![1]!);
        return void say(command, '250 OK');
      }
      if (command === 'DATA') {
        if (!this.mode.answer?.DATA) data = true;
        return void say(command, '354 Go on');
      }
      if (command === 'QUIT') return void socket.end('221 Bye\r\n');
      void say(command, '250 OK');
    };
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const end = data ? buffer.indexOf('\r\n.\r\n') : buffer.indexOf('\r\n');
        if (end < 0) return;
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + (data ? 5 : 2));
        if (!data) onLine(part);
        else {
          data = false;
          if (this.mode.hangAt === 'END') return;
          if (this.mode.dropAt === 'END') return void socket.destroy();
          mail!.raw = part;
          if (!this.mode.answer?.END) this.received.push(mail!);
          void say('END', '250 Queued');
        }
      }
    });
  }
}

/** The text part of an email, decoded */
export function textOf(m: Received): string {
  return part(m, 'text/plain');
}
export const htmlOf = (m: Received) => part(m, 'text/html');
function part(m: Received, type: string): string {
  const at = m.raw.indexOf(`Content-Type: ${type}`);
  if (at < 0) throw new Error(`No ${type} in the email.`);
  const [head, ...rest] = m.raw.slice(at).split('\r\n\r\n');
  const body = rest.join('\r\n\r\n').split('\r\n--')[0]!;
  const encoding = /Content-Transfer-Encoding: (\S+)/i.exec(head!)?.[1]?.toLowerCase();
  if (encoding === 'base64') return Buffer.from(body, 'base64').toString('utf8');
  if (encoding !== 'quoted-printable') return body.replaceAll('\r\n', '\n');
  const bytes = body
    .replace(/=\r\n/g, '')
    .replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(bytes, 'latin1').toString('utf8').replaceAll('\r\n', '\n');
}
export const headerOf = (m: Received, name: string) =>
  new RegExp(`^${name}: (.*(?:\r\n[ \t].*)*)`, 'im').exec(m.raw.split('\r\n\r\n')[0]!)?.[1];
export const codeOf = (m: Received) => /^\d{6}$/m.exec(textOf(m))![0];
export const linkOf = (m: Received) => /^https?:\S+$/m.exec(textOf(m))![0];
