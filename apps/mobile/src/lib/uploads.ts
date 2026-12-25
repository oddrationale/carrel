import {
  ApiError,
  createBookSender,
  createClient,
  pace,
  sendFile,
  type CarrelClient,
  type Piece,
  type Sent,
  type Wire,
} from '@carrel/client';
import { requireOptionalNativeModule } from 'expo';
import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { router } from 'expo-router';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { useInvalidateLibrary } from '@/api/queries';
import { useSession } from '@/session/SessionProvider';

import { fetchWithTimeout } from './url';

/** A file that was chosen or shared. Its name is what the other app says: to show and to send, never for a path. */
export interface PhoneFile {
  uri: string;
  name: string;
  size: number;
}

interface Sharing {
  offer(books: boolean, anyFile: boolean): void;
  take(): Promise<{ uri: string; name: string | null; size: number | null }[]>;
  copy(uri: string, to: string): Promise<number>;
  addListener(event: 'shared', tell: () => void): { remove(): void };
}
/** (See the READMEs in `modules`.) */
const sharing = requireOptionalNativeModule<Sharing>('CarrelSharing');
const downloads = requireOptionalNativeModule<{ leave?: () => Promise<void> }>('CarrelDownloads');

// (A piece is in memory while it is sent.)
pace.most = 4 * 1024 * 1024;
const REQUEST_MS = 120_000;
/** A piece takes about ten seconds. After this long, the connection it was sent over is gone. */
const PIECE_MS = 40_000;

/** (Android knows no better kind for some, like AZW3.) */
const TYPES = [
  'application/epub+zip',
  'application/pdf',
  'application/x-mobipocket-ebook',
  'application/vnd.amazon.ebook',
  'application/vnd.amazon.mobi8-ebook',
  'application/octet-stream',
  'audio/*',
];

export const CANT_OPEN = 'Can’t open these files. Try again.';
/** What they choose on this phone. None when they go back. */
export async function pickFiles(): Promise<PhoneFile[]> {
  const { assets } = await getDocumentAsync({
    type: TYPES,
    multiple: true,
    copyToCacheDirectory: false,
  });
  return (assets ?? []).map(({ uri, name, size = 0 }) => ({ uri, name, size }));
}

const copies = new Directory(Paths.cache, 'uploads');
let copied = 0;

/** The phone's own files are read where they are. Others can come from the internet, and only from the start. */
const isOnPhone = (uri: string) =>
  /^content:\/\/(media|com\.android\.(externalstorage|providers\.(media|downloads))\.documents)\//.test(
    uri,
  );

/** Sends one file, and gives its upload id. */
export async function sendFromPhone(
  { uri, name, size }: PhoneFile,
  onSent: (s: Sent) => void,
  stop: AbortSignal,
) {
  let copy: File | undefined;
  let handle: ReturnType<File['open']> | undefined;
  try {
    try {
      if (!isOnPhone(uri)) {
        copies.create({ intermediates: true, idempotent: true });
        copy = new File(copies, String(++copied));
        await sharing!.copy(uri, copy.uri);
      }
      handle = (copy ?? new File(uri)).open(FileMode.ReadOnly);
    } catch {
      const isFull = copy && Paths.availableDiskSpace < size;
      throw new ApiError(
        400,
        'file_gone',
        isFull
          ? 'This phone is full. Free up some space.'
          : 'This file was moved or changed. Choose it again.',
      );
    }
    const from = handle;
    const slice = (at: number, end: number): Piece => ({
      size: end - at,
      async arrayBuffer() {
        from.offset = at;
        return (await from.readBytes(end - at)).buffer as ArrayBuffer;
      },
    });
    // (Not every app says when a file was changed. Its name, size and both ends tell it apart.)
    return await sendFile(
      { name, size: from.size ?? 0, lastModified: 0, slice },
      onSent,
      stop,
      wire,
    );
  } finally {
    handle?.close();
    if (copy?.exists) copy.delete();
  }
}

/** Whoever is signed in. */
let signedIn: { api: CarrelClient; changed: () => void };
/** The server, with the time it takes to add a large file. */
export const uploadsTo = () => signedIn.api;

const wire: Wire<Piece> = {
  start: ({ name, size: sizeBytes }, key) => signedIn.api.startUpload({ name, sizeBytes, key }),
  progress: (id) => signedIn.api.uploadProgress(id),
  finish: (id) => signedIn.api.finishUpload(id),
  async put(to, piece, _moved, stop) {
    const body = await piece.arrayBuffer();
    return 'whole' in to
      ? { id: (await signedIn.api.upload(to.whole, body, stop)).id }
      : signedIn.api.uploadPiece(to.id, to.at, body, stop);
  },
  now: Date.now,
  // (Android cuts the app off when it isn't on screen. That is no reason to give up.)
  online: () => AppState.currentState === 'active',
  pause: (ms, stop) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        app.remove();
        stop.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      const app = AppState.addEventListener('change', (state) => state === 'active' && done());
      stop.addEventListener('abort', done);
    }),
};

export const sender = createBookSender<PhoneFile>({
  api: () => signedIn.api,
  send: sendFromPhone,
  changed: () => signedIn.changed(),
});
export const useSending = () => useSyncExternalStore(sender.subscribe, sender.list);

/** Uploads go in the name of whoever is signed in, from any screen: a link can open a book before anything else. */
export function useUploadsTo() {
  const { session, client } = useSession();
  const invalidate = useInvalidateLibrary();
  const api = useMemo(() => {
    if (!session || session.ended || session.unproven) return client;
    const { serverUrl: baseUrl, token } = session;
    return createClient({
      baseUrl,
      getToken: () => token,
      credentials: 'omit',
      // (Only pieces can be stopped.)
      fetch: (input, init) => fetchWithTimeout(init?.signal ? PIECE_MS : REQUEST_MS)(input, init),
      saysLevel: true,
      // (Asked with the client of the session, it ends that.)
      onUnauthorized: () => void client.me().catch(() => {}),
    });
  }, [session, client]);
  useEffect(() => {
    signedIn = { api, changed: () => void invalidate() };
  });
}

/** For as long as someone is signed in: their uploads, and what other apps share. */
export function useUploads() {
  const { session } = useSession();

  // Someone else, or nobody. What was shared since waits in the module until someone has signed in.
  const who = session && `${session.serverUrl} ${session.user.id}`;
  useEffect(() => (who ? sender.forget : undefined), [who]);

  useEffect(() => {
    void downloads?.leave?.().catch(() => {});
    if (copies.exists) copies.delete();
    if (!sharing) return;
    sharing.offer(true, false);
    const take = async () => {
      const files = await sharing.take();
      if (!files.length) return;
      sender.choose(
        files.map(({ uri, name, size }) => ({ uri, name: name ?? 'No name', size: size ?? 0 })),
      );
      router.navigate('/sources');
    };
    void take();
    const shared = sharing.addListener('shared', () => void take());
    return () => shared.remove();
  }, []);
}
