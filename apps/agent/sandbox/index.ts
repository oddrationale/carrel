import { createHmac } from 'node:crypto';
import { defineSandbox, type SandboxProxyConfig } from 'managed-deepagents';

const {
  AGENT_IMAGE_ID: snapshotId,
  CARREL_URL,
  CARREL_AUDIO_KEY: audioKey,
  MDA_INGRESS_SECRET: secret,
} = process.env;

/**
 * The way to the paid audio service, if there is a key for it. LangSmith's proxy asks Carrel about each request, and
 * only an answer from there puts the key on it (services/paid-audio.ts in the server). The computer never has the key:
 * what is `opaque` can't be read back. A fixed rule with the key instead would skip the question.
 */
const audio = (chat: string) => ({
  match_hosts: ['openrouter.ai'],
  url: `${CARREL_URL}/agent/audio`,
  full_request: true,
  // (Has to be there. With `full_request` nothing is kept.)
  ttl_seconds: 60,
  request_headers: [
    { name: 'x-carrel-chat', type: 'plaintext', value: chat },
    {
      name: 'x-carrel-proof',
      type: 'opaque',
      value: createHmac('sha256', secret!).update(`audio ${chat}`).digest('hex'),
    },
    { name: 'x-carrel-audio-key', type: 'opaque', value: audioKey },
  ],
});

/**
 * A small computer for each chat that works with files. LangSmith makes it at the first command or file, stops it after
 * 10 minutes without use and keeps its files. Carrel deletes it with the chat (deleteChat in the server).
 *
 * It holds no keys and reaches only the Carrel server, whose links bring files in and out, and what Carrel lets through
 * to the audio service. A book can trick the programs that open it; whatever it does then stays in there.
 */
export const sandbox = defineSandbox({
  idleTtlSeconds: 600,
  deleteAfterStopSeconds: 0,
  defaultTimeout: 600,
  vCpus: 2,
  memBytes: 4294967296,
  fsCapacityBytes: 17179869184,
  // (In here because `mda` takes only fixed values above. Without an image the agent has no files, and all else works.)
  resolve: ({ thread }) => {
    if (!snapshotId || !CARREL_URL) return null;
    const { host, hostname } = new URL(CARREL_URL);
    const callbacks = audioKey && secret && thread ? [audio(thread.id)] : [];
    return defineSandbox({
      snapshotId,
      // Whose it is. Carrel looks for those whose chat is gone (deleteLostComputers). This takes the `langsmith` in
      // package.json: without it, `mda` deploys an older one that leaves the labels out.
      labels: { 'carrel-server': host, ...(thread && { 'carrel-chat': thread.id }) },
      proxyConfig: {
        access_control: {
          allow_list: [`${hostname}:443`, ...callbacks.map(() => 'openrouter.ai:443')],
        },
        // (LangSmith takes them, but the type doesn't know them yet.)
        ...(callbacks.length ? { callbacks } : {}),
      } as SandboxProxyConfig,
    });
  },
});
