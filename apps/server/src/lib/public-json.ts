/**
 * Reads a small JSON document from an address somebody else chose, without letting them use the server to reach
 * what only it can: this computer, the local network, or a cloud's own addresses.
 *
 * The check is on the addresses the name stands for, and only those are connected to, so a name can't stand for one
 * address while it is checked and for another afterwards. Redirects aren't followed. Time and size are limited.
 */
import { lookup } from 'node:dns';
import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const MAX_MS = 5_000;
const MAX_BYTES = 64 * 1024;

/** What isn't on the public internet (IANA's special-purpose addresses), or stands for an IPv4 address. */
const SPECIAL = new BlockList();
for (const net of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
]) {
  const [address, bits] = net.split('/') as [string, string];
  SPECIAL.addSubnet(address, Number(bits), address.includes(':') ? 'ipv6' : 'ipv4');
}
/** Every public IPv6 address is in here. */
const IPV6 = new BlockList();
IPV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 6) return IPV6.check(address, 'ipv6') && !SPECIAL.check(address, 'ipv6');
  return family === 4 && !SPECIAL.check(address, 'ipv4');
}

/** Looks a name up for a connection, and gives it only public addresses. */
export const publicLookup: LookupFunction = (host, options, done) =>
  lookup(host, { ...options, all: true }, (error, found) => {
    const open = error ? [] : found.filter((a) => isPublicAddress(a.address));
    if (!open.length) done(error ?? new Error('not a public address'), '');
    else if (options.all) done(null, open);
    else done(null, open[0]!.address, open[0]!.family);
  });

export async function readPublicJson(url: string): Promise<unknown> {
  const u = new URL(url);
  // An address instead of a name isn't looked up, so it wouldn't be checked.
  if (u.protocol !== 'https:' || u.port || isIP(u.hostname.replace(/^\[|\]$/g, '')))
    throw new Error('not a public https address');
  return readJson(https.get, u, publicLookup);
}

/** (Apart for the tests, which have no public address.) */
export async function readJson(
  get: typeof https.get,
  url: URL,
  lookup: LookupFunction,
  maxMs = MAX_MS,
): Promise<unknown> {
  const res = await new Promise<IncomingMessage>((resolve, reject) =>
    get(
      url,
      {
        lookup,
        // No connection from before, which something else may have made.
        agent: false,
        signal: AbortSignal.timeout(maxMs),
        headers: { accept: 'application/json' },
      },
      resolve,
    ).on('error', reject),
  );
  try {
    if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new Error('too large');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    res.destroy();
  }
}
