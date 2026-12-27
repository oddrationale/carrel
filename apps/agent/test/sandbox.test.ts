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
