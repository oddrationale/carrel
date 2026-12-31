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

/** All of it in one value, so that it is there as a whole or not at all. Without a user: nobody. */
const KEY = 'carrel.session';
/** What apps from before 0.14 had instead. Nothing reads them any more. */
const OLD_KEYS = ['carrel.token', 'carrel.user'];

const parse = (text: string | null): Partial<SignIn> | null => {
  try {
    return JSON.parse(text ?? 'null') as Partial<SignIn> | null;
  } catch {
    return null;
  }
};

export function createSessionStore(vault: Vault) {
  let writing: Promise<unknown> = Promise.resolve();
  /** One after the other: the last one asked for is the one that stays. */
  const write = (value: Partial<SignIn>): Promise<void> => {
    const job = writing.then(() => vault.set(KEY, JSON.stringify({ version: 1, ...value })));
    writing = job.catch(() => {});
    return job;
  };

  return {
    /** Who was signed in. */
    async read(): Promise<SignIn | null> {
      const kept = parse(await vault.get(KEY));
      // (What can't be removed now is at the next start.)
      for (const key of OLD_KEYS) vault.remove(key).catch(() => {});
      if (!kept?.user?.id || !kept.serverUrl) return null;
      return { serverUrl: kept.serverUrl, token: kept.token ?? '', user: kept.user };
    },
    signedIn: ({ serverUrl, token, user }: SignIn) => write({ serverUrl, token, user }),
    /** They have to sign in again. */
    ended: ({ serverUrl, user }: Pick<SignIn, 'serverUrl' | 'user'>) =>
      write({ serverUrl, token: '', user }),
    signedOut: () => write({}),
  };
}

/**
 * For good, with what is on the phone. `letGo` comes first: once the token is revoked, the answer to a request that was
 * still under way says that the sign-in has ended. That must not close the phone before it is cleared. When `revoke`
 * fails they stay signed in, and `goBack` undoes `letGo`.
 */
export async function leave<T>({
  letGo,
  revoke,
  clear,
  goBack,
}: {
  letGo: () => void;
  revoke: () => Promise<unknown>;
  clear: () => Promise<T>;
  goBack?: () => void;
}): Promise<T> {
  letGo();
  try {
    await revoke();
  } catch (error) {
    goBack?.();
    throw error;
  }
  return clear();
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
