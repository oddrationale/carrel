import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { SESSION_FILE, fileSessionStore } from '../src/session.js';

const cfg = (dir: string, over = {}) => ({
  url: 'https://carrel.example.com',
  email: 'owner@example.com',
  password: 'fake-password',
  configDir: dir,
  ...over,
});

describe('fileSessionStore', () => {
  it('saves the token privately and loads it back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'carrel-admin-'));
    const store = fileSessionStore(cfg(dir));
    expect(store.load()).toBeNull();
    store.save('fake-token');
    expect(store.load()).toBe('fake-token');
    expect(statSync(join(dir, SESSION_FILE)).mode & 0o777).toBe(0o600);
    store.clear();
    expect(store.load()).toBeNull();
  });

  it('ignores a session saved for another server or account', () => {
    const dir = mkdtempSync(join(tmpdir(), 'carrel-admin-'));
    fileSessionStore(cfg(dir)).save('fake-token');
    expect(fileSessionStore(cfg(dir, { url: 'https://other.example.com' })).load()).toBeNull();
    expect(fileSessionStore(cfg(dir, { email: 'someone@example.com' })).load()).toBeNull();
    writeFileSync(join(dir, SESSION_FILE), 'not json');
    expect(fileSessionStore(cfg(dir)).load()).toBeNull();
    expect(readFileSync(join(dir, SESSION_FILE), 'utf8')).toBe('not json');
  });
});
