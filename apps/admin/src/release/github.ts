/** Reading and asking GitHub, with the login of `gh` (or GH_TOKEN). */
import { execFileSync } from 'node:child_process';
import { again, MINUTES, sleep } from './again.ts';

export const REPO =
  process.env.CARREL_REPO || process.env.GITHUB_REPOSITORY || 'oddrationale/carrel';

export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** GitHub gave no answer. A request that changes something may or may not have arrived. */
export class Unreachable extends Error {}

export interface GitHub {
  api<T>(this: void, method: string, path: string, body?: unknown): Promise<T>;
  graphql<T>(query: string, variables: Record<string, unknown>): Promise<T>;
}

/** What GitHub itself says about an error, on one line. Empty when it isn't GitHub that answers, such as a proxy. */
function reason(text: string): string {
  try {
    const { message, details, errors } = JSON.parse(text) as {
      message?: string;
      details?: { message?: string };
      errors?: (string | { message?: string })[];
    };
    const all = [message ?? details?.message];
    if (Array.isArray(errors))
      all.push(...errors.map((e) => (typeof e === 'string' ? e : e.message)));
    return all.filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 500);
  } catch {
    return '';
  }
}

/** Questions are asked again when there is no answer, or one of a server in trouble. What changes something isn't. */
export function gitHub(fetcher: typeof fetch = fetch, token = findToken(), pause = sleep): GitHub {
  const once = async <T>(method: string, url: string, body?: unknown): Promise<T> => {
    const what = `${method} ${new URL(url).pathname}`;
    let res: Response;
    let text: string;
    try {
      res = await fetcher(url, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-GitHub-Api-Version': '2022-11-28',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
      });
      text = await res.text();
    } catch (e) {
      throw new Unreachable(`GitHub didn't answer ${what} (${(e as Error).message}).`, {
        cause: e,
      });
    }
    if (!res.ok) {
      const why = reason(text);
      throw new GitHubError(
        res.status,
        `GitHub answered ${res.status} for ${what}${why ? `: ${why}` : ''}`,
      );
    }
    return (text ? JSON.parse(text) : undefined) as T;
  };
  const noAnswer = (e: unknown) =>
    e instanceof Unreachable || (e instanceof GitHubError && e.status >= 500);
  const call = <T>(method: string, url: string, body?: unknown, asks = method === 'GET') =>
    again(() => once<T>(method, url, body), noAnswer, asks ? MINUTES : [], pause);
  return {
    api: (method, path, body) => call(method, `https://api.github.com/repos/${REPO}${path}`, body),
    async graphql<T>(query: string, variables: Record<string, unknown>) {
      const answer = await call<{ data: T; errors?: { message: string }[] }>(
        'POST',
        'https://api.github.com/graphql',
        { query, variables },
        !/^\s*mutation\b/.test(query),
      );
      if (answer.errors?.length) throw new Error(answer.errors.map((e) => e.message).join('; '));
      return answer.data;
    },
  };
}

function findToken(): string {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    return execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}
