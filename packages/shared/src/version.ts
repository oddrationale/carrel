/**
 * The API level: one number for what the server and its apps can say to each other. The server sends
 * its level in a header on every API answer and in GET /status; the apps send theirs on every request.
 *
 * - Raise API_LEVEL by one when the API changes (an addition, or a removal).
 * - Raise MIN_APP_API_LEVEL only to remove or change something apps still use: to the first level
 *   that no longer needs it, after an app with that level has been published. Apps below it are told
 *   to update instead of failing in odd ways.
 *
 * - Raise MIN_SERVER_API_LEVEL to drop what the apps still do for older servers. An app says "Update your Carrel
 *   server" to anything below it, and goes on with what is on the phone.
 *
 * A request without a level is never stopped: scripts and agents send none, nor do the web's own links and pictures.
 */
export const API_LEVEL = 34;
export const MIN_APP_API_LEVEL = 28;
export const MIN_SERVER_API_LEVEL = 28;

/** Sent both ways: the app's level on requests, the server's on answers. */
export const API_LEVEL_HEADER = 'Carrel-Api-Level';

/** On every API answer: what the server's clock shows, in milliseconds. */
export const SERVER_TIME_HEADER = 'Carrel-Time';

/** 426 with this code: the app is older than the server accepts. */
export const APP_TOO_OLD = 'app_too_old';

/** The number in an API level header, or undefined when there is none. */
export function parseApiLevel(header: string | null | undefined): number | undefined {
  return header && /^\d{1,9}$/.test(header) ? Number(header) : undefined;
}

/** Whether a server with this status refuses this app. */
export function appIsTooOld(status: { minAppApiLevel?: number }, level = API_LEVEL): boolean {
  return level < (status.minAppApiLevel ?? 0);
}
