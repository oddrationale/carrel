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
      return file;
    });
    expect(seen).toEqual(['/cfg/admin.env']);
    expect(cfg).toEqual({
      url: 'https://file.example.com',
      email: 'a@example.com',
      password: 'fake-password',
      configDir: '/cfg',
    });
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
    ).toThrow(/Missing CARREL_EMAIL, CARREL_PASSWORD.*\/cfg\/admin\.env/);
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
