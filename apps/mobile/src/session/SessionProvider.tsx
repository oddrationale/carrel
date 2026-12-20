import { createClient, type User } from '@carrel/client';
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

import { KEYS, storage } from '@/lib/storage';
import { fetchWithTimeout } from '@/lib/url';

export type CarrelClient = ReturnType<typeof createClient>;

interface Session {
  serverUrl: string;
  token: string;
  user: User;
}

interface SessionContextValue {
  /** null until storage has been read. */
  status: 'loading' | 'signedOut' | 'signedIn';
  session: Session | null;
  /** Server chosen on the connect screen (kept after sign-out so the user doesn't retype it). */
  serverUrl: string | null;
  setServerUrl: (url: string) => Promise<void>;
  /** Client for the current session (bearer token). Throws if signed out. */
  client: CarrelClient;
  /** A token-less client for an arbitrary server (connect + sign-in screens). */
  clientFor: (baseUrl: string) => CarrelClient;
  signIn: (baseUrl: string, email: string, password: string) => Promise<User>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/** What the server shows in its device list: the phone model, e.g. "Pixel 8". */
export function deviceName(): string {
  return Device.modelName || Device.deviceName || 'Android phone';
}

const timeoutFetch = fetchWithTimeout(15000);

export function clientFor(
  baseUrl: string,
  getToken?: () => string | null,
  onUnauthorized?: () => void,
) {
  return createClient({
    baseUrl,
    getToken,
    credentials: 'omit',
    fetch: timeoutFetch,
    onUnauthorized: onUnauthorized ? () => onUnauthorized() : undefined,
  });
}

export function SessionProvider({
  children,
  onSignedOut,
}: {
  children: ReactNode;
  onSignedOut?: () => void;
}) {
  const [status, setStatus] = useState<SessionContextValue['status']>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [serverUrl, setServerUrlState] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);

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
          tokenRef.current = token;
          setSession({ serverUrl: url, token, user });
          setStatus('signedIn');
        } else {
          setStatus('signedOut');
        }
      } catch {
        setStatus('signedOut');
      }
    })();
  }, []);

  const clearLocal = useCallback(async () => {
    tokenRef.current = null;
    setSession(null);
    setStatus('signedOut');
    onSignedOut?.();
    await Promise.all([storage.remove(KEYS.token), storage.remove(KEYS.user)]).catch(() => {});
  }, [onSignedOut]);

  const client = useMemo(() => {
    if (!session) {
      return new Proxy({} as CarrelClient, {
        get() {
          throw new Error('Not signed in');
        },
      });
    }
    return clientFor(
      session.serverUrl,
      () => tokenRef.current,
      () => void clearLocal(),
    );
  }, [session, clearLocal]);

  const setServerUrl = useCallback(async (url: string) => {
    setServerUrlState(url);
    await storage.set(KEYS.serverUrl, url);
  }, []);

  const signIn = useCallback(async (baseUrl: string, email: string, password: string) => {
    const res = await clientFor(baseUrl).login({
      email: email.trim(),
      password,
      kind: 'device',
      deviceName: deviceName(),
    });
    await Promise.all([
      storage.set(KEYS.serverUrl, baseUrl),
      storage.set(KEYS.token, res.token),
      storage.setJSON(KEYS.user, res.user),
    ]);
    tokenRef.current = res.token;
    setServerUrlState(baseUrl);
    setSession({ serverUrl: baseUrl, token: res.token, user: res.user });
    setStatus('signedIn');
    return res.user;
  }, []);

  const signOut = useCallback(async () => {
    if (session) {
      // Best effort: revoke the token on the server, but sign out locally regardless.
      await clientFor(session.serverUrl, () => tokenRef.current)
        .logout()
        .catch(() => undefined);
    }
    await clearLocal();
  }, [session, clearLocal]);

  const value = useMemo<SessionContextValue>(
    () => ({
      status,
      session,
      serverUrl,
      setServerUrl,
      client,
      clientFor: (u) => clientFor(u),
      signIn,
      signOut,
    }),
    [status, session, serverUrl, setServerUrl, client, signIn, signOut],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside <SessionProvider>');
  return ctx;
}
