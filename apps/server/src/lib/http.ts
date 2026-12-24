import type { PreviewResponse } from '@carrel/shared';

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    /** What the change would do now, when it takes the person's yes (services/effects.ts) */
    public preview?: PreviewResponse,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Not found') => new HttpError(404, 'not_found', what);
export const badRequest = (msg: string, code = 'bad_request') => new HttpError(400, code, msg);
export const unauthorized = (msg = 'Sign in to continue.') =>
  new HttpError(401, 'unauthorized', msg);
export const forbidden = (msg = 'Not allowed.') => new HttpError(403, 'forbidden', msg);
export const conflict = (msg: string, code = 'conflict') => new HttpError(409, code, msg);
