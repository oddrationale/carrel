import { afterEach, expect, it, vi } from 'vite-plus/test';

afterEach(() => vi.unstubAllEnvs());

it('gives each chat a computer that says whose it is, and reaches only the Carrel server', async () => {
  vi.stubEnv('AGENT_IMAGE_ID', 'image');
  vi.stubEnv('CARREL_URL', 'https://carrel.example.com');
  const { sandbox } = await import('../sandbox/index');
  const made = sandbox.resolve?.({ thread: { id: 'chat' } } as never);
  expect(made?.options).toEqual({
    snapshotId: 'image',
    labels: { 'carrel-server': 'carrel.example.com', 'carrel-chat': 'chat' },
    proxyConfig: { access_control: { allow_list: ['carrel.example.com:443'] } },
  });
});
