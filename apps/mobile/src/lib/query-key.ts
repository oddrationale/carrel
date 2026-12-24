/**
 * What the keys of queries start with: the server and the person, so that nobody ever sees what was loaded for
 * someone else. (Nothing that was loaded with a sign-in shows after it has ended, except what is on the phone.)
 */
export const queryKeyOf = (
  session: { serverUrl: string; user: { id: string }; ended?: boolean } | null,
) => (session && !session.ended ? `${session.serverUrl} ${session.user.id}` : 'signed-out');
