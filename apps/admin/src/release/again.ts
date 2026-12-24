/**
 * Asking once more when a server gives no answer. Only for questions: what changes something may have arrived.
 * Plain Node runs this too, so it imports nothing.
 */

/** Seconds between tries. About four minutes together: a lost connection shouldn't end a wait of 20 minutes. */
export const MINUTES = [2, 5, 15, 30, 60, 60, 60];
/** For what is asked before anything is waited for: a server that is down should be said soon. */
export const MOMENT = [2, 5, 15];

export type Sleep = (ms: number) => Promise<void>;
export const sleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function again<T>(
  ask: () => Promise<T>,
  noAnswer: (e: unknown) => boolean,
  waits: number[],
  pause = sleep,
): Promise<T> {
  for (const seconds of waits)
    try {
      return await ask();
    } catch (e) {
      if (!noAnswer(e)) throw e;
      await pause(seconds * 1000);
    }
  return ask();
}

/** A proxy in front of a server that isn't there. */
class Away extends Error {
  readonly res: Response;
  constructor(res: Response) {
    super(`answered ${res.status}`);
    this.res = res;
  }
}

/** A `fetch` that repeats GET requests, and no others. */
export function patient(fetcher: typeof fetch, waits: number[], pause = sleep): typeof fetch {
  return async (input, init) => {
    if ((init?.method ?? 'GET') !== 'GET' || input instanceof Request) return fetcher(input, init);
    const ask = async () => {
      const res = await fetcher(input, init);
      if ([502, 503, 504].includes(res.status)) throw new Away(res);
      // The connection can also go while the answer comes in. A download is passed on as it comes.
      if (!res.body || res.headers.has('content-disposition')) return res;
      const { status, statusText, headers } = res;
      return new Response(await res.arrayBuffer(), { status, statusText, headers });
    };
    return again(ask, () => true, waits, pause).catch((e: unknown) => {
      if (e instanceof Away) return e.res;
      throw e;
    });
  };
}
