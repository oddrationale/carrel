import { ApiError } from '@carrel/client';

import { displayHost } from '@/lib/url';

/** Why a status check failed, in words the owner can act on. */
export function connectError(e: unknown, url: string): string {
  const host = displayHost(url);
  if (e instanceof ApiError) {
    if (e.status === 0)
      return `Can’t reach ${host}. Check the address and that the server is running.`;
    if (e.status === 404 || typeof e.body === 'string')
      return `${host} doesn’t look like a Carrel server.`;
    return `${host} answered with an error (${e.status}). Try again in a moment.`;
  }
  return `Can’t reach ${host}. Check the address and that the server is running.`;
}
