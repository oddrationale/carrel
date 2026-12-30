import { readFileSync } from 'node:fs';
import type { PutBookmarkRequest, PutProgressRequest } from '@carrel/client';
import { expect, it, vi } from 'vite-plus/test';
import { hasNewApp } from '../../mobile/src/lib/new-app';
import { openPhone } from '../../mobile/src/offline/phone';
import { folderDisk } from './folder-disk';
import { makeServer, noMarksOrCards } from './phone-server';

// The Android app under its first package name, which gets no updates once there is one with another.

const manifest = JSON.parse(
  readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'),
) as object;
const naming = (id: string) => ({ ...manifest, related_applications: [{ platform: 'play', id }] });

it('hears of a new app only from a server that names another one', () => {
  expect(hasNewApp(manifest, 'org.carrel.app')).toBe(false);
  expect(hasNewApp(naming('org.carrel.app'), 'org.carrel.app')).toBe(false);
  expect(hasNewApp(naming('com.example.new'), 'org.carrel.app')).toBe(true);
  expect(hasNewApp(naming('com.example.new'), undefined)).toBe(false);
});

it('is ready to be replaced when the server has every change made offline', async () => {
  const disk = folderDisk();
  const server = makeServer(() => disk);
  const phone = openPhone({ disk, userId: 'ishmael' });
  try {
    const told = vi.fn();
    phone.onSent(told);
    expect(phone.allSent).toBe(true);
    phone.bookmarks.save({
      id: 'a',
      editionId: 'moby-e',
      locator: { editionId: 'moby-e', href: 'c1' },
      fraction: 0.5,
      name: null,
      createdAt: '2026-12-30T10:00:00.000Z',
    } as never);
    expect(phone.allSent).toBe(false);
    const { places } = phone;
    phone.connect(null);
    places.keep(
      { locator: { editionId: 'moby-e', href: 'c1' }, fraction: 0.5, label: '' },
      places.moved(),
    );

    const client = {
      ...noMarksOrCards,
      bookmarks: () => Promise.resolve(null),
      highlights: () => Promise.resolve(null),
      putBookmark: (id: string, body: PutBookmarkRequest) => Promise.resolve({ id, ...body }),
      book: (id: string) => server.remote.book(id),
      progress: () => Promise.resolve(null),
      putProgress: (editionId: string, body: PutProgressRequest) =>
        Promise.resolve({ ...body, editionId, updatedAt: body.clientUpdatedAt }),
      libraryCatalog: () => server.libraryCatalog(),
    };
    phone.connect({ client: client as never, url: 'https://carrel', remote: server.remote });
    await vi.waitFor(() => expect(phone.unsent).toBe(0));
    await phone.bookmarks.sync();
    expect(phone.allSent).toBe(true);
    expect(told).toHaveBeenCalled();
  } finally {
    phone.close();
    disk.end();
  }
});
