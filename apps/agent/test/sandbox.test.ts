import { createHmac } from 'node:crypto';
import { afterAll, expect, it, vi } from 'vite-plus/test';

vi.stubEnv('AGENT_IMAGE_ID', 'image');
vi.stubEnv('CARREL_URL', 'https://carrel.example.com');
afterAll(() => vi.unstubAllEnvs());
// (Loaded here, because that takes seconds on a slow machine and would count as the test's time.)
const { sandbox } = await import('../sandbox/index');

it('gives each chat a computer that says whose it is, and reaches only the Carrel server', () => {
  const made = sandbox.resolve?.({ thread: { id: 'chat' } } as never);
  expect(made?.options).toEqual({
    snapshotId: 'image',
    labels: { 'carrel-server': 'carrel.example.com', 'carrel-chat': 'chat' },
    proxyConfig: { access_control: { allow_list: ['carrel.example.com:443'] } },
  });
});

it('lets paid audio through only when Carrel says so, and never shows the key', async () => {
  vi.resetModules();
  vi.stubEnv('CARREL_AUDIO_KEY', 'fake-audio-key');
  vi.stubEnv('MDA_INGRESS_SECRET', 'fake-secret');
  const { sandbox: paid } = await import('../sandbox/index');
  const { proxyConfig } = paid.resolve!({ thread: { id: 'chat' } } as never)!.options as any;
  expect(proxyConfig.access_control.allow_list).toEqual([
    'carrel.example.com:443',
    'openrouter.ai:443',
  ]);
  // (A rule that puts a header on by itself would go past Carrel.)
  expect(proxyConfig.rules).toBeUndefined();
  const [{ request_headers: headers, ...callback }, ...more] = proxyConfig.callbacks;
  expect(more).toEqual([]);
  expect(callback).toEqual({
    match_hosts: ['openrouter.ai'],
    url: 'https://carrel.example.com/agent/audio',
    full_request: true,
    ttl_seconds: 60,
  });
  // As services/paid-audio.ts in the server works it out
  const proof = createHmac('sha256', 'fake-secret').update('audio chat').digest('hex');
  expect(headers).toEqual([
    { name: 'x-carrel-chat', type: 'plaintext', value: 'chat' },
    { name: 'x-carrel-proof', type: 'opaque', value: proof },
    { name: 'x-carrel-audio-key', type: 'opaque', value: 'fake-audio-key' },
  ]);
});
