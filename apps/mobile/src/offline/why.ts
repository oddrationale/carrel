import { ApiError } from '@carrel/client';

/**
 * Why a request failed, by whether Carrel itself said so. A proxy without the server behind it, or the sign-in
 * page of a hotel's Wi-Fi, can answer with the same numbers, and must not cost anyone their books or session.
 */
export function whyItFailed(error: unknown): 'gone' | 'ended' | 'connection' {
  if (error instanceof ApiError) {
    if (error.status === 404 && error.code === 'not_found') return 'gone';
    if (error.status === 401 && error.code === 'unauthorized') return 'ended';
  }
  return 'connection';
}
