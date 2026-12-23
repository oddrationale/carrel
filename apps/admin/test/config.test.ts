import { describe, expect, it } from 'vite-plus/test';
import { ConfigError, configDir, loadConfig, parseEnvFile } from '../src/config.js';

describe('parseEnvFile', () => {
  it('reads KEY=value lines, skipping comments and blanks', () => {
    const text = [
      '# Carrel admin login',
      '',
      'CARREL_URL=https://carrel.example.com',
      'export CARREL_EMAIL = "owner@example.com"',
      "CARREL_PASSWORD='p=ss word#1'",
      'not a setting',
    ].join('\n');
    expect(parseEnvFile(text)).toEqual({
      CARREL_URL: 'https://carrel.example.com',
      CARREL_EMAIL: 'owner@example.com',
      CARREL_PASSWORD: 'p=ss word#1',
    });
  });
});

describe('loadConfig', () => {
  const file =
    'CARREL_URL=https://file.example.com/\nCARREL_EMAIL=a@example.com\nCARREL_PASSWORD=fake-password';

  it('reads admin.env from CARREL_CONFIG_DIR', () => {
    const seen: string[] = [];
    const cfg = loadConfig({ CARREL_CONFIG_DIR: '/cfg' }, (p) => {
      seen.push(p);
      return p.endsWith('admin.env') ? file : null;
    });
    expect(seen).toEqual(['/cfg/admin.env', '/cfg/dokploy.env']);
    expect(cfg).toEqual({
      url: 'https://file.example.com',
      email: 'a@example.com',
      password: 'fake-password',
      configDir: '/cfg',
    });
  });

  it('reads the deploy webhook from dokploy.env, admin.env or the environment', () => {
    const files: Record<string, string> = {
      '/cfg/admin.env': file,
      '/cfg/dokploy.env':
        '# deploy only\nCARREL_DEPLOY_WEBHOOK=https://host.example/api/deploy/compose/fake-token',
    };
    const cfg = loadConfig({ CARREL_CONFIG_DIR: '/cfg' }, (p) => files[p] ?? null);
    expect(cfg.deployWebhook).toBe('https://host.example/api/deploy/compose/fake-token');
    expect(cfg.deployBranch).toBeUndefined();
    const env = loadConfig(
      {
        CARREL_CONFIG_DIR: '/cfg',
        CARREL_DEPLOY_WEBHOOK: 'https://other.example/x',
        CARREL_DEPLOY_BRANCH: 'prod',
      },
      (p) => files[p] ?? null,
    );
    expect(env).toMatchObject({ deployWebhook: 'https://other.example/x', deployBranch: 'prod' });
  });

  it('lets the environment override the file and strips /api/v1', () => {
    const cfg = loadConfig(
      { CARREL_CONFIG_DIR: '/cfg', CARREL_URL: 'http://localhost:3000/api/v1' },
      () => file,
    );
    expect(cfg.url).toBe('http://localhost:3000');
    expect(cfg.email).toBe('a@example.com');
  });

  it('defaults to ~/.config/carrel', () => {
    expect(configDir({ HOME: '/home/someone' })).toBe('/home/someone/.config/carrel');
  });

  it('names what is missing and where to put it', () => {
    expect(() =>
      loadConfig({ CARREL_CONFIG_DIR: '/cfg', CARREL_URL: 'https://x.example' }, () => null),
    ).toThrow(/Missing CARREL_EMAIL\..*\/cfg\/admin\.env/);
  });

  it('does without a password', () => {
    const cfg = loadConfig(
      { CARREL_CONFIG_DIR: '/cfg', CARREL_URL: 'https://x.example', CARREL_EMAIL: 'a@example.com' },
      () => null,
    );
    expect(cfg).toEqual({ url: 'https://x.example', email: 'a@example.com', configDir: '/cfg' });
  });

  it('rejects a URL without a scheme', () => {
    expect(() =>
      loadConfig(
        { CARREL_URL: 'carrel.example.com', CARREL_EMAIL: 'a@b.c', CARREL_PASSWORD: 'x' },
        () => null,
      ),
    ).toThrow(ConfigError);
  });
});
