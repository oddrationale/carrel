/**
 * Reading a document from an address somebody else chose: never from this computer or the local network, and never
 * for long, or much of it.
 */
import http from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import { isPublicAddress, publicLookup, readJson, readPublicJson } from '../src/lib/public-json.js';

const hits: string[] = [];
const server = http.createServer((req, res) => {
  hits.push(req.url!);
  if (req.url === '/moved') return void res.writeHead(302, { location: '/ok' }).end();
  if (req.url === '/silent') return;
  if (req.url === '/slow') return void res.write('{');
  if (req.url === '/endless') {
    const more = () => {
      while (res.write('x'.repeat(8192)));
    };
    res.on('drain', more);
    return more();
  }
  res.end(req.url === '/ok' ? '{"a":1}' : 'not JSON');
});
let port = 0;
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const here: LookupFunction = (_host, options, done) =>
  options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4);
const read = (path: string, lookup = here, ms = 5000) =>
  readJson(
    http.get as Parameters<typeof readJson>[0],
    new URL(`http://app.example:${port}${path}`),
    lookup,
    ms,
  );

it('tells public addresses from the others', () => {
  for (const a of ['1.1.1.1', '172.15.0.1', '172.32.0.1', '223.255.255.255', '2606:4700::1111'])
    expect(isPublicAddress(a), a).toBe(true);
  for (const a of [
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '127.8.8.8',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:1.1.1.1',
    '64:ff9b::a00:1',
    '2002:7f00:1::',
    '2001:0:1::1',
    'fc00::1',
    'fd00:ec2::254',
    'fe80::1',
    'fe80::1%eth0',
    'ff02::1',
    'localhost',
    '',
  ])
    expect(isPublicAddress(a), a).toBe(false);
});

it('reads nothing from a name that stands for a private address', async () => {
  hits.length = 0;
  await expect(read('/ok', publicLookup)).rejects.toThrow();
  await expect(
    readJson(http.get as any, new URL(`http://localhost:${port}/ok`), publicLookup),
  ).rejects.toThrow('not a public address');
  for (const url of [
    'http://app.example/x',
    'https://app.example:8443/x',
    'https://127.0.0.1/x',
    'https://1.1.1.1/x',
    'https://2130706433/x',
    'https://[::1]/x',
  ])
    await expect(readPublicJson(url), url).rejects.toThrow('not a public https address');
  await expect(readPublicJson('https://localhost/x')).rejects.toThrow('not a public address');
  expect(hits).toEqual([]);
});

it('follows no redirects, and gives up on what is slow, large or not JSON', async () => {
  expect(await read('/ok')).toEqual({ a: 1 });
  hits.length = 0;
  await expect(read('/moved')).rejects.toThrow('HTTP 302');
  expect(hits).toEqual(['/moved']);
  await expect(read('/silent', here, 100)).rejects.toThrow();
  await expect(read('/slow', here, 100)).rejects.toThrow();
  await expect(read('/endless')).rejects.toThrow('too large');
  await expect(read('/text')).rejects.toThrow();
});
