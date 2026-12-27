import { describe, expect, it } from 'vite-plus/test';
import { calls } from '../src/agent/deploy.js';

const settings = {
  ASK_CARREL_PRIVATE: 'off',
  LANGSMITH_API_KEY: 'fake-key',
  LANGSMITH_WORKSPACE_ID: 'fake-workspace',
  MDA_INGRESS_SECRET: 'fake-secret-of-at-least-32-characters',
  CARREL_URL: 'https://carrel.example.com/',
};
const env = { CARREL_CONFIG_DIR: '/cfg' };
const file = Object.entries(settings)
  .map(([k, v]) => `${k}=${v}`)
  .join('\n');
const read = (path: string) => (path === '/cfg/agent.env' ? file : null);

describe('agent:deploy', () => {
  it('gives the agent its secret and the server’s address, and only mda the key', () => {
    const deploy = calls([], env, read, Date.parse('2027-01-08T00:00:00Z'));
    expect(deploy.args.map((a) => a[0])).toEqual(['deploy']);
    expect(deploy.settings).toBe(
      'MDA_INGRESS_SECRET=fake-secret-of-at-least-32-characters\nCARREL_URL=https://carrel.example.com\n' +
        'LANGSMITH_TRACING=true\nLANGSMITH_TRACING_V2=false\nLANGCHAIN_TRACING_V2=false\n' +
        'LANGCHAIN_TRACING=false\nLANGSMITH_HIDE_INPUTS=false\nLANGSMITH_HIDE_OUTPUTS=false\nLANGSMITH_HIDE_METADATA=false\n' +
        'CARREL_AUDIO_KEY=off\n',
    );
    expect(deploy.env).toMatchObject({
      LANGSMITH_API_KEY: 'fake-key',
      LANGSMITH_WORKSPACE_ID: 'fake-workspace',
      // Nothing younger than a week.
      npm_config_before: '2027-01-01T00:00:00.000Z',
    });
    // Other people on the computer can see arguments.
    expect(deploy.args.join(' ')).not.toMatch(/fake/);
  });

  it('reports the same privacy mode on check and deploy and can explicitly restore tracing', () => {
    const saved = (path: string) =>
      read(path)?.replace('ASK_CARREL_PRIVATE=off', 'ASK_CARREL_PRIVATE=on') ?? null;
    for (const args of [[], ['--check']]) {
      const deploy = calls(args, env, saved);
      expect(deploy.privacy).toBe(true);
      const previous = {
        LANGSMITH_TRACING_V2: 'true',
        LANGCHAIN_TRACING_V2: 'true',
        LANGCHAIN_TRACING: 'true',
      };
      const next = {
        ...previous,
        ...Object.fromEntries(
          deploy.settings
            .trim()
            .split('\n')
            .map((line) => line.split('=')),
        ),
      };
      for (const key of Object.keys(previous)) expect(next).toHaveProperty(key, 'false');
      expect(() => calls(args, env, () => file.replace('ASK_CARREL_PRIVATE=off', ''))).toThrow(
        'Add ASK_CARREL_PRIVATE=on or ASK_CARREL_PRIVATE=off to /cfg/agent.env.',
      );
      expect(deploy.settings).toContain('LANGSMITH_TRACING=false\n');
      for (const name of ['INPUTS', 'OUTPUTS', 'METADATA'])
        expect(deploy.settings).toContain(`LANGSMITH_HIDE_${name}=true\n`);
      expect(calls(args, { ...env, ASK_CARREL_PRIVATE: 'off' }, saved).settings).toBe(
        calls(args, env, read).settings,
      );
      expect(() => calls(args, { ...env, ASK_CARREL_PRIVATE: 'typo' }, saved)).toThrow(/on or off/);
    }
  });

  it('gives the agent a key for audio when there is one, and never says it', () => {
    const key = 'sk-or-fake-0123456789abcdef';
    const from = (e: object, saved: string | null = null) =>
      calls([], { ...env, ...settings, ...e }, (p) => (p === '/cfg/openrouter.key' ? saved : null));
    // (Said, so that a key from before doesn't stay there.)
    expect(from({}).settings).toContain('\nCARREL_AUDIO_KEY=off\n');
    for (const got of [from({ OPENROUTER_API_KEY: key }), from({}, `${key}\n`)]) {
      expect(got.settings.split('\n')).toContain(`CARREL_AUDIO_KEY=${key}`);
      expect(got.args.join(' ')).not.toContain(key);
    }
    expect(() => from({}, `${key}\nMDA_INGRESS_SECRET=x`)).toThrow(/^The key in .* isn’t one\.$/);
  });

  it('changes nothing with --check', () => {
    expect(calls(['--check'], env, read).args).toEqual([['connections', 'list'], ['build']]);
  });

  it('stops without all settings, and never says what they are', () => {
    const wrong = (change: Partial<typeof settings>, argv: string[] = []) => {
      try {
        calls(argv, { ...env, ...settings, ...change }, () => null);
        return 'went on';
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(wrong({})).toBe('went on');
    expect(wrong({ LANGSMITH_API_KEY: '', CARREL_URL: '' })).toBe(
      'Missing LANGSMITH_API_KEY, CARREL_URL. Set them in the environment or in /cfg/agent.env.',
    );
    expect(wrong({ CARREL_URL: 'http://localhost:3000' })).toMatch(/https/);
    expect(wrong({ CARREL_URL: 'carrel' })).toMatch(/https/);
    expect(wrong({ MDA_INGRESS_SECRET: 'fake-short' })).toBe(
      'MDA_INGRESS_SECRET must have at least 32 characters.',
    );
    expect(wrong({}, ['--dry-run'])).toMatch(/only --check/);
  });
});
