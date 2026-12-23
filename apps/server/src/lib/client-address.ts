/**
 * Who is calling. Behind a reverse proxy the connection comes from the proxy, which adds the address
 * it was called from to the end of X-Forwarded-For. Anything before that was sent by the caller, who
 * can write what they like there. So only the entry added by the outermost proxy of ours counts: the
 * one TRUSTED_PROXIES places from the right.
 */
import { BlockList, isIP } from 'node:net';
import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';

/** Where our own proxies are: this machine, a container network, the local network or a VPN. */
const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['100.64.0.0', 10],
] as const)
  PRIVATE.addSubnet(net, bits, 'ipv4');
PRIVATE.addAddress('::1', 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');
PRIVATE.addSubnet('fe80::', 10, 'ipv6');

/** A plain address from what a socket or a proxy gives (some add the port), or null. */
function plain(raw: string | undefined): string | null {
  let s = raw?.trim() ?? '';
  const withPort = /^\[(.+)\](?::\d+)?$/.exec(s) ?? /^([\d.]+):\d+$/.exec(s);
  if (withPort) s = withPort[1]!;
  s = s.replace(/%.*$/, '').toLowerCase();
  // An IPv4 caller on a socket that takes both.
  const v4 = /^::ffff:([\d.]+)$/.exec(s);
  if (v4) s = v4[1]!;
  return isIP(s) ? s : null;
}

/** The caller's address, given the connection's address and the X-Forwarded-For header. */
export function addressFrom(
  socket: string | undefined,
  forwardedFor: string | undefined,
  trustedProxies: number,
): string {
  const direct = plain(socket);
  if (!direct) return 'unknown';
  if (!trustedProxies || !forwardedFor) return direct;
  // Not from a proxy of ours, so the caller wrote the header.
  if (!PRIVATE.check(direct, isIP(direct) === 6 ? 'ipv6' : 'ipv4')) return direct;
  const list = forwardedFor.split(',');
  // A shorter list went through fewer proxies than there are; all of it is theirs.
  return plain(list[Math.max(0, list.length - trustedProxies)]) ?? direct;
}

export function clientAddress(c: Context, trustedProxies: number): string {
  let socket: string | undefined;
  try {
    socket = getConnInfo(c).remote.address;
  } catch {
    /* no connection: a request made in the process, as in tests */
  }
  return addressFrom(socket, c.req.header('x-forwarded-for'), trustedProxies);
}

/** What to count an address by: one IPv6 customer has at least a /64, so that counts as one. */
export function addressKey(address: string): string {
  if (isIP(address) !== 6) return address;
  const [head = '', tail] = address.split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const groups =
    tail === undefined
      ? start
      : [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end];
  return `${groups
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(':')}::/64`;
}
