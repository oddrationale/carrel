import { createHmac } from 'node:crypto';
import { createMiddleware } from 'langchain';
import type { ManagedRuntime, SandboxProxyConfig } from 'managed-deepagents';

const { CARREL_URL, CARREL_AUDIO_KEY, MDA_INGRESS_SECRET: secret } = process.env;
/** For the paid audio service. Without one the deployment says `off`. */
const key = CARREL_AUDIO_KEY === 'off' ? undefined : CARREL_AUDIO_KEY;
export const hasAudio = !!(key && secret && CARREL_URL);

/**
 * The way to the paid audio service. LangSmith's proxy asks Carrel about each request, and only an answer from there
 * puts the key on it (services/paid-audio.ts in the server). The computer never has the key: what is `opaque` can't be
 * read back. A fixed rule with the key instead would skip the question.
 */
const callback = (chat: string) => ({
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
    { name: 'x-carrel-audio-key', type: 'opaque', value: key },
  ],
});

/** What each chat's computer may reach in the current run */
const runs = new Map<string, { proxy: SandboxProxyConfig; opened?: Promise<void> }>();

export function reaches(chat: string | undefined, host: string): SandboxProxyConfig {
  const proxy = { access_control: { allow_list: [`${host}:443`] } };
  if (chat && hasAudio) runs.set(chat, { proxy });
  return proxy;
}

type Computer = NonNullable<ManagedRuntime['backend']>;

/**
 * The key isn't there when the computer is made: when LangSmith refuses that, the error can repeat what was sent.
 * Afterwards the runtime sends the settings again whenever they changed, before the next command, and takes what is
 * secret out of an error. If LangSmith doesn't take them, the chat goes on without paid audio.
 */
export async function openAudio(computer: Computer, chat: string): Promise<void> {
  await computer.open();
  const run = runs.get(chat);
  if (!run) return;
  run.opened ??= (async () => {
    const { proxy } = run;
    const before = { ...proxy };
    // (LangSmith takes callbacks, but the type doesn't know them yet.)
    Object.assign(proxy, {
      access_control: {
        allow_list: [...proxy.access_control!.allow_list!, 'openrouter.ai:443'],
      },
      callbacks: [callback(chat)],
    });
    try {
      await computer.execute('true');
    } catch {
      console.warn('Ask Carrel goes on without paid audio: LangSmith didn’t take the settings.');
      delete (proxy as { callbacks?: unknown }).callbacks;
      Object.assign(proxy, before);
    }
  })();
  await run.opened;
}

export const paidAudio = createMiddleware({
  name: 'PaidAudio',
  async wrapToolCall(request, handler) {
    const { backend, thread } = request.runtime as ManagedRuntime;
    if (hasAudio && request.toolCall.name === 'execute' && backend && thread)
      await openAudio(backend, thread.id);
    return handler(request);
  },
});
