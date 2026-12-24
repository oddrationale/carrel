import { ApiError, createClient, type AuthResponse, type User } from '@carrel/client';
import * as Device from 'expo-device';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { clock, places, placesSignedIn } from '@/lib/places';
import { KEYS, storage } from '@/lib/storage';
import { fetchWithTimeout, noWebPages } from '@/lib/url';
import { hasBooks, offline, phoneSignedIn, phoneSignedOut } from '@/offline';

import { LEVEL_HEADERS, setAppTooOld } from './appVersion';

export type CarrelClient = ReturnType<typeof createClient>;

interface Session {
  serverUrl: string;
  /** Empty when `ended`. */
  token: string;
  user: User;
  /**
   * The server doesn't take the sign-in any more, and there are books on the phone. Those stay and still open;
   * everything else waits until they have signed in again.
   */
  ended?: boolean;
}

interface SessionContextValue {
  /** null until storage has been read. */
  status: 'loading' | 'signedOut' | 'signedIn';
  session: Session | null;
  /** Server chosen on the connect screen (kept after sign-out so the user doesn't retype it). */
  serverUrl: string | null;
  /** What that server calls itself, when it was just looked up. */
  serverName: string | null;
  setServerUrl: (url: string, name?: string) => Promise<void>;
  /** Client for the current session (bearer token). Throws if signed out. */
  client: CarrelClient;
  /** A token-less client for an arbitrary server (connect + sign-in screens). */
  clientFor: (baseUrl: string) => CarrelClient;
  signIn: (baseUrl: string, email: string, password: string) => Promise<User>;
  /** With a one-time code, and with a new password if one is given. */
  signInWithCode: (baseUrl: string, code: string, newPassword?: string) => Promise<User>;
  /** With the 6 digits from an email, and what asking for it returned. */
  signInWithEmailCode: (baseUrl: string, request: string, code: string) => Promise<User>;
  /** Also takes their books and places from this phone. */
  signOut: () => Promise<void>;
  /** Gives up the sign-in on this phone, but not what is on it: to sign in at another address. */
  endSession: () => Promise<void>;
  /**
   * Point this phone at a new address for the same server (a new domain, say).
   * Keeps the sign-in when the server accepts the current token there; otherwise
   * returns 'signInNeeded' and changes nothing.
   */
  moveServer: (url: string) => Promise<'moved' | 'signInNeeded'>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/** What the server shows in its device list: the phone model, e.g. "Pixel 8". */
export function deviceName(): string {
  return Device.modelName || Device.deviceName || 'Android phone';
}

const timeoutFetch = noWebPages(fetchWithTimeout(15000));

/** What every request gets while the session has ended, without asking the server. */
const signInAgain: typeof fetch = async () =>
  new Response(
    JSON.stringify({
      error: { code: 'unauthorized', message: 'Sign in again to do this.' },
    }),
    { status: 401, headers: { 'Content-Type': 'application/json' } },
  );

export function clientFor(
  baseUrl: string,
  getToken?: () => string | null,
  onUnauthorized?: () => void,
  using: typeof fetch = timeoutFetch,
) {
  return createClient({
    baseUrl,
    getToken,
    credentials: 'omit',
    fetch: using,
    // (Only if Carrel says so itself, and not something between it and the phone.)
    onUnauthorized: onUnauthorized
      ? (err) => {
          if (err.code === 'unauthorized') onUnauthorized();
        }
      : undefined,
    // (Only the server they are signed in to: another one can have another time.)
    onServerTime: onUnauthorized ? (time) => clock.heard(time) : undefined,
    onTooOld: () => setAppTooOld(true),
  });
}

export function SessionProvider({
  children,
  onSignedOut,
  onSessionEnded,
  onServerChanged,
}: {
  children: ReactNode;
  onSignedOut?: () => void;
  /** They have to sign in again, but stay where they are: there are books on the phone. */
  onSessionEnded?: () => void;
  /** The signed-in server moved to a new address: drop anything tied to the old one. */
  onServerChanged?: () => void;
}) {
  const [status, setStatus] = useState<SessionContextValue['status']>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [serverUrl, setServerUrlState] = useState<string | null>(null);
  const [serverName, setServerName] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);

  const clearLocal = useCallback(async () => {
    tokenRef.current = null;
    places.signedOut();
    offline.ended();
    setSession(null);
    setStatus('signedOut');
    onSignedOut?.();
    await Promise.all([storage.remove(KEYS.token), storage.remove(KEYS.user)]).catch(() => {});
  }, [onSignedOut]);

  /** Without a sign-in, but with this person's books. Their places are kept until it is there again. */
  const beginEnded = useCallback((serverUrl: string, user: User) => {
    tokenRef.current = null;
    phoneSignedIn(user.id, null);
    placesSignedIn(user.id, clientFor(serverUrl, undefined, undefined, signInAgain), serverUrl);
    setSession({ serverUrl, token: '', user, ended: true });
    setStatus('signedIn');
  }, []);

  /** The server doesn't take the sign-in any more. (`token`: there can be a newer one by now.) */
  const sessionEnded = useCallback(
    async ({ serverUrl, token, user }: Session) => {
      if (tokenRef.current !== token) return;
      if (!hasBooks()) return clearLocal();
      beginEnded(serverUrl, user);
      onSessionEnded?.();
      // (Without a token and with a user: that is how the next start knows.)
      await storage.remove(KEYS.token).catch(() => {});
    },
    [beginEnded, clearLocal, onSessionEnded],
  );

  const begin = useCallback(
    (next: Session) => {
      tokenRef.current = next.token;
      const { serverUrl, user } = next;
      const using = clientFor(
        serverUrl,
        () => next.token,
        () => void sessionEnded(next),
      );
      phoneSignedIn(user.id, {
        client: using,
        url: serverUrl,
        headers: () => ({ ...LEVEL_HEADERS, ...using.authHeaders() }),
      });
      placesSignedIn(user.id, using, serverUrl);
      setServerUrlState(serverUrl);
      setSession(next);
      setStatus('signedIn');
    },
    [sessionEnded],
  );

  // Once, when the app starts. (What `begin` depends on stays the same as long as the app runs.)
  const beginRef = useRef({ begin, beginEnded });
  useEffect(() => {
    void (async () => {
      try {
        const [url, token, user] = await Promise.all([
          storage.get(KEYS.serverUrl),
          storage.get(KEYS.token),
          storage.getJSON<User>(KEYS.user),
        ]);
        setServerUrlState(url);
        if (url && token && user) {
          beginRef.current.begin({ serverUrl: url, token, user });
          return;
        }
        if (url && user) {
          phoneSignedIn(user.id, null);
          if (hasBooks()) return beginRef.current.beginEnded(url, user);
        }
        setStatus('signedOut');
      } catch {
        setStatus('signedOut');
      }
    })();
  }, []);

  const client = useMemo(() => {
    if (!session) {
      return new Proxy({} as CarrelClient, {
        get() {
          throw new Error('Not signed in');
        },
      });
    }
    if (session.ended) return clientFor(session.serverUrl, undefined, undefined, signInAgain);
    return clientFor(
      session.serverUrl,
      () => session.token,
      () => void sessionEnded(session),
    );
  }, [session, sessionEnded]);

  const setServerUrl = useCallback(async (url: string, name?: string) => {
    setServerUrlState(url);
    setServerName(name ?? null);
    await storage.set(KEYS.serverUrl, url);
  }, []);

  const signedIn = useCallback(
    async (baseUrl: string, res: AuthResponse) => {
      await Promise.all([
        storage.set(KEYS.serverUrl, baseUrl),
        storage.set(KEYS.token, res.token),
        storage.setJSON(KEYS.user, res.user),
      ]);
      begin({ serverUrl: baseUrl, token: res.token, user: res.user });
      return res.user;
    },
    [begin],
  );
  const signIn = useCallback(
    async (baseUrl: string, email: string, password: string) =>
      signedIn(
        baseUrl,
        await clientFor(baseUrl).login({
          email: email.trim(),
          password,
          kind: 'device',
          deviceName: deviceName(),
        }),
      ),
    [signedIn],
  );
  const signInWithCode = useCallback(
    async (baseUrl: string, code: string, newPassword?: string) =>
      signedIn(
        baseUrl,
        await clientFor(baseUrl).signInWithCode({
          code,
          newPassword,
          kind: 'device',
          deviceName: deviceName(),
        }),
      ),
    [signedIn],
  );
  const signInWithEmailCode = useCallback(
    async (baseUrl: string, request: string, code: string) =>
      signedIn(
        baseUrl,
        await clientFor(baseUrl).signInWithEmailCode({
          request,
          code,
          kind: 'device',
          deviceName: deviceName(),
        }),
      ),
    [signedIn],
  );

  /** Best effort: revoke the token on the server. What happens on the phone doesn't depend on it. */
  const revoke = useCallback(async () => {
    if (!session || session.ended) return;
    await clientFor(session.serverUrl, () => session.token)
      .logout()
      .catch(() => undefined);
  }, [session]);

  const signOut = useCallback(async () => {
    await revoke();
    places.forget();
    phoneSignedOut();
    await clearLocal();
  }, [revoke, clearLocal]);

  const endSession = useCallback(async () => {
    await revoke();
    if (session && !session.ended) await sessionEnded(session);
  }, [revoke, session, sessionEnded]);

  const moveServer = useCallback(
    async (url: string) => {
      if (!session || session.ended) return 'signInNeeded' as const;
      const token = session.token;
      try {
        const me = await clientFor(url, () => token).me();
        if (me.user.id !== session.user.id) return 'signInNeeded' as const;
      } catch (e) {
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
          return 'signInNeeded' as const;
        }
        throw e;
      }
      await storage.set(KEYS.serverUrl, url);
      onServerChanged?.();
      begin({ ...session, serverUrl: url });
      return 'moved' as const;
    },
    [session, onServerChanged, begin],
  );

  const value = useMemo<SessionContextValue>(
    () => ({
      status,
      session,
      serverUrl,
      serverName,
      setServerUrl,
      client,
      clientFor: (u) => clientFor(u),
      signIn,
      signInWithCode,
      signInWithEmailCode,
      signOut,
      endSession,
      moveServer,
    }),
    [
      status,
      session,
      serverUrl,
      serverName,
      setServerUrl,
      client,
      signIn,
      signInWithCode,
      signInWithEmailCode,
      signOut,
      endSession,
      moveServer,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside <SessionProvider>');
  return ctx;
}
