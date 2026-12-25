import {
  ApiError,
  createClient,
  type AuthResponse,
  type ServerClock,
  type User,
} from '@carrel/client';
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
import { unsureAnswer } from '@/lib/unsureAnswer';
import { fetchWithTimeout, noWebPages } from '@/lib/url';
import {
  askedInVain,
  closePhone,
  connectionOf,
  isOpen,
  nobodysPhone,
  phoneOf,
  type Phone,
} from '@/offline';

import { LEVEL_HEADERS, setAppTooOld } from './appVersion';
import { createSessionStore, provenFetch, replaceSignIn } from './session-store';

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
  /** From an older app, which kept these apart: nothing is sent until the server says whose token it is. */
  unproven?: boolean;
  /** What is on this phone for them. Whatever waits for an answer holds on to this one. */
  phone: Phone;
}
type SignIn = Omit<Session, 'phone'>;

interface SessionContextValue {
  /** null until storage has been read. */
  status: 'loading' | 'signedOut' | 'signedIn';
  session: Session | null;
  /** The books and places on this phone of whoever is signed in. */
  phone: Phone;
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
  /** Also takes their books and places from this phone. Returns whether all of that has gone. */
  signOut: () => Promise<boolean>;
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
/** For whoever is signed in: when a request can't get through, the library soon shows that it can't. */
const ownFetch: typeof fetch = async (input, init) => {
  try {
    return await timeoutFetch(input, init);
  } catch (error) {
    askedInVain();
    throw error;
  }
};
const kept = createSessionStore(storage);

/** What every request gets while the session has ended, without asking the server. */
const signInAgain: typeof fetch = async () =>
  new Response(
    JSON.stringify({
      error: { code: 'unauthorized', message: 'Sign in again to do this.' },
    }),
    { status: 401, headers: { 'Content-Type': 'application/json', ...LEVEL_HEADERS } },
  );

export function clientFor(
  baseUrl: string,
  getToken?: () => string | null,
  signedIn?: { onUnauthorized: () => void; clock: ServerClock },
  using: typeof fetch = timeoutFetch,
) {
  return createClient({
    baseUrl,
    getToken,
    credentials: 'omit',
    fetch: using,
    // (Only if Carrel says so itself, and not something between it and the phone.)
    onUnauthorized: signedIn
      ? (err) => {
          if (err.code === 'unauthorized') signedIn.onUnauthorized();
        }
      : undefined,
    // (Only the server they are signed in to: another one can have another time.)
    onServerTime: signedIn ? (time) => signedIn.clock.heard(time) : undefined,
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

  const clearLocal = useCallback(
    async (phone: Phone) => {
      tokenRef.current = null;
      closePhone(phone);
      setSession(null);
      setStatus('signedOut');
      onSignedOut?.();
      await kept.signedOut().catch(() => {});
    },
    [onSignedOut],
  );

  /** Without a sign-in, but with this person's books. Their places are kept until it is there again. */
  const beginEnded = useCallback((serverUrl: string, user: User) => {
    tokenRef.current = null;
    const phone = phoneOf(user.id);
    phone.connect(null);
    setSession({ serverUrl, token: '', user, ended: true, phone });
    setStatus('signedIn');
  }, []);

  /** The server doesn't take the sign-in any more. (`token`: there can be a newer one by now.) */
  const sessionEnded = useCallback(
    async ({ serverUrl, token, user, phone }: Session) => {
      if (tokenRef.current !== token) return;
      if (!phone.downloads.books().length) return clearLocal(phone);
      beginEnded(serverUrl, user);
      onSessionEnded?.();
      await kept.ended({ serverUrl, user }).catch(() => {});
    },
    [beginEnded, clearLocal, onSessionEnded],
  );

  const begin = useCallback(
    ({ serverUrl, token, user, unproven }: SignIn) => {
      tokenRef.current = token;
      const phone = phoneOf(user.id);
      const next: Session = { serverUrl, token, user, phone, unproven };
      setServerUrlState(serverUrl);
      setSession(next);
      setStatus('signedIn');
      if (unproven) return phone.connect(null);
      const using = clientFor(serverUrl, () => token, {
        onUnauthorized: () => void sessionEnded(next),
        clock: phone.clock,
      });
      const headers = () => ({ ...LEVEL_HEADERS, ...using.authHeaders() });
      phone.connect(connectionOf(using, serverUrl, headers));
    },
    [sessionEnded],
  );

  // Once, when the app starts. (What `begin` depends on stays the same as long as the app runs.)
  const beginRef = useRef({ begin, beginEnded });
  useEffect(() => {
    void (async () => {
      try {
        const found = await kept.read();
        if (found?.token) return beginRef.current.begin(found);
        setServerUrlState(await storage.get(KEYS.serverUrl));
        if (found) {
          const { serverUrl, user } = found;
          setServerUrlState(serverUrl);
          const phone = phoneOf(user.id);
          if (phone.downloads.books().length) return beginRef.current.beginEnded(serverUrl, user);
          closePhone(phone);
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
    const { serverUrl, token, user, unproven } = session;
    const signedIn = {
      onUnauthorized: () => void sessionEnded(session),
      clock: session.phone.clock,
    };
    if (!unproven) return clientFor(serverUrl, () => token, signedIn, ownFetch);
    const prove = async () => {
      const me = await clientFor(serverUrl, () => token, signedIn).me();
      if (tokenRef.current !== token) throw new Error('Someone else can be signed in by now.');
      if (me.user.id !== user.id) {
        void sessionEnded(session);
        throw new Error('This sign-in is someone else’s.');
      }
      await kept.signedIn({ serverUrl, token, user });
      if (tokenRef.current === token) begin({ serverUrl, token, user });
    };
    return clientFor(serverUrl, () => token, signedIn, provenFetch(prove, ownFetch));
  }, [session, sessionEnded, begin]);

  const setServerUrl = useCallback(async (url: string, name?: string) => {
    setServerUrlState(url);
    setServerName(name ?? null);
    await storage.set(KEYS.serverUrl, url);
  }, []);

  /** Keeps `next` in place of the sign-in that is in use now, if there is one. */
  const replace = useCallback(
    (next: SignIn) => {
      const before = session && !session.ended ? session : null;
      return replaceSignIn(kept, next, {
        letGo: () => before?.phone.connect(null),
        goBack: () => {
          if (before && isOpen(before.phone)) begin(before);
        },
      });
    },
    [session, begin],
  );

  const signedIn = useCallback(
    async (baseUrl: string, res: AuthResponse) => {
      const next = { serverUrl: baseUrl, token: res.token, user: res.user };
      const before = tokenRef.current;
      // (From here on a late answer to the one before ends nothing.)
      tokenRef.current = next.token;
      try {
        await replace(next);
      } catch (error) {
        tokenRef.current = before;
        throw error;
      }
      await storage.set(KEYS.serverUrl, baseUrl).catch(() => {});
      begin(next);
      return res.user;
    },
    [begin, replace],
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
    const phone = session?.phone;
    await revoke();
    // (Someone else can have signed in while that took its time.)
    if (!phone || !isOpen(phone)) return true;
    const gone = phone.signOut();
    await unsureAnswer.set(null);
    await clearLocal(phone);
    return gone;
  }, [session, revoke, clearLocal]);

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
      // (That took a while.)
      if (tokenRef.current !== token) return 'signInNeeded' as const;
      const next = { serverUrl: url, token, user: session.user };
      await replace(next);
      await storage.set(KEYS.serverUrl, url).catch(() => {});
      onServerChanged?.();
      begin(next);
      return 'moved' as const;
    },
    [session, onServerChanged, begin, replace],
  );

  const value = useMemo<SessionContextValue>(
    () => ({
      status,
      session,
      phone: session?.phone ?? nobodysPhone,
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
