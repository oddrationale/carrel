import type { User } from '@carrel/client';

/** The phone's secure storage (lib/storage.ts). Each of these can fail, and Android can end the app between two. */
export interface Vault {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface SignIn {
  serverUrl: string;
  /** Empty: they have to sign in again. What is on the phone still opens. */
  token: string;
  user: User;
}
export interface Found extends SignIn {
  /** Put together from separate values: the token can be someone else's. See `provenFetch`. */
  unproven?: true;
}

export const SESSION_KEYS = {
  /** All of it in one value, so that it is there as a whole or not at all. Without a user: nobody. */
  session: 'carrel.session',
  /** Until 0.13 they were apart. */
  oldServerUrl: 'carrel.serverUrl',
  oldToken: 'carrel.token',
  oldUser: 'carrel.user',
} as const;

const parse = <T>(text: string | null): T | null => {
  try {
    return JSON.parse(text ?? 'null') as T | null;
  } catch {
    return null;
  }
};

export function createSessionStore(vault: Vault) {
  let writing: Promise<unknown> = Promise.resolve();
  /** One after the other: the last one asked for is the one that stays. */
  const write = (value: Partial<SignIn>): Promise<void> => {
    const job = writing.then(async () => {
      await vault.set(SESSION_KEYS.session, JSON.stringify({ version: 1, ...value }));
      await clearOld();
    });
    writing = job.catch(() => {});
    return job;
  };
  /** (If that fails: they don't count any more.) */
  const clearOld = () =>
    Promise.all([vault.remove(SESSION_KEYS.oldToken), vault.remove(SESSION_KEYS.oldUser)]).catch(
      () => {},
    );

  return {
    /** Who was signed in. */
    async read(): Promise<Found | null> {
      const text = await vault.get(SESSION_KEYS.session);
      if (text !== null) {
        const kept = parse<Partial<SignIn>>(text);
        if (!kept?.user?.id || !kept.serverUrl) return null;
        return { serverUrl: kept.serverUrl, token: kept.token ?? '', user: kept.user };
      }
      const [serverUrl, token, user] = await Promise.all([
        vault.get(SESSION_KEYS.oldServerUrl),
        vault.get(SESSION_KEYS.oldToken),
        vault.get(SESSION_KEYS.oldUser).then((old) => parse<User>(old)),
      ]);
      if (!serverUrl || !user?.id) return null;
      return { serverUrl, token: token ?? '', user, ...(token ? { unproven: true as const } : {}) };
    },
    signedIn: ({ serverUrl, token, user }: SignIn) => write({ serverUrl, token, user }),
    /** They have to sign in again. */
    ended: ({ serverUrl, user }: Pick<SignIn, 'serverUrl' | 'user'>) =>
      write({ serverUrl, token: '', user }),
    signedOut: () => write({}),
  };
}

/**
 * Another sign-in, or another address, in place of the one that is in use. `letGo` comes first: Android can end the
 * app before the next one is used, and what it downloads by itself would go on with the one before. `goBack`: the
 * next one couldn't be kept.
 */
export async function replaceSignIn(
  store: Pick<ReturnType<typeof createSessionStore>, 'signedIn'>,
  next: SignIn,
  { letGo, goBack }: { letGo: () => void; goBack: () => void },
): Promise<void> {
  letGo();
  try {
    await store.signedIn(next);
  } catch (error) {
    goBack();
    throw error;
  }
}

/**
 * Asks nothing for this person until the server has said that the token is theirs. `prove` finds that out, and fails
 * when it isn't, or when there is no answer. Then the next request tries again.
 */
export function provenFetch(prove: () => Promise<void>, using: typeof fetch): typeof fetch {
  let proof: Promise<void> | null = null;
  return async (...request) => {
    proof ??= prove().catch((error: unknown) => {
      proof = null;
      throw error;
    });
    await proof;
    return using(...request);
  };
}
