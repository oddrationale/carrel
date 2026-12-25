import { ApiError } from '@carrel/client';

import { displayHost } from '@/lib/url';

/** Why a status check failed, in words the owner can act on. */
export function connectError(e: unknown, url: string): string {
  const host = displayHost(url);
  if (e instanceof ApiError) {
    if (e.code === 'server_too_old') return e.message;
    if (e.status === 0)
      return `Can’t reach ${host}. Check the address and that the server is running.`;
    return `${host} has a problem (error ${e.status}). Try again later.`;
  }
  return `Can’t reach ${host}. Check the address and that the server is running.`;
}
