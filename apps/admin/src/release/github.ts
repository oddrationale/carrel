/** Reading and asking GitHub, with the login of `gh` (or GH_TOKEN). */
import { execFileSync } from 'node:child_process';

export const REPO =
  process.env.CARREL_REPO || process.env.GITHUB_REPOSITORY || 'oddrationale/carrel';

export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface GitHub {
  api<T>(this: void, method: string, path: string, body?: unknown): Promise<T>;
  graphql<T>(query: string, variables: Record<string, unknown>): Promise<T>;
}

export function gitHub(fetcher: typeof fetch = fetch, token = findToken()): GitHub {
  const call = async <T>(method: string, url: string, body?: unknown): Promise<T> => {
    const res = await fetcher(url, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-GitHub-Api-Version': '2022-11-28',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok)
      throw new GitHubError(
        res.status,
        `GitHub answered ${res.status} for ${method} ${new URL(url).pathname}`,
      );
    return (text ? JSON.parse(text) : undefined) as T;
  };
  return {
    api: (method, path, body) => call(method, `https://api.github.com/repos/${REPO}${path}`, body),
    async graphql<T>(query: string, variables: Record<string, unknown>) {
      const answer = await call<{ data: T; errors?: { message: string }[] }>(
        'POST',
        'https://api.github.com/graphql',
        { query, variables },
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
