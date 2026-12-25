import { ApiError } from '@carrel/client';

import { displayHost } from '@/lib/url';

/** Why a status check failed, in words the owner can act on. */
export function connectError(e: unknown, url: string): string {
  const host = displayHost(url);
  if (e instanceof ApiError) {
    if (e.status === 0)
      return `Can’t reach ${host}. Check the address and that the server is running.`;
    if (e.status === 404 || typeof e.body === 'string')
      return `${host} is not a Carrel server. Check the address.`;
    return `${host} has a problem (error ${e.status}). Try again later.`;
  }
  return `Can’t reach ${host}. Check the address and that the server is running.`;
}
