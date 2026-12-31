import type { PersonOnServer, SignInSettings } from './schemas.js';

/** What Settings says about passwords on this server, and what can be done there. Nothing where there is no choice. */
export function passwordsLine(
  s: SignInSettings,
): { text: string; turn?: 'on' | 'off' | undefined } | undefined {
  if (s.passwordsOff)
    return {
      text: s.passwords
        ? 'Passwords still work while this server can’t send email.'
        : 'Passwords are off.',
      turn: s.owner ? 'on' : undefined,
    };
  if (!s.owner || !s.canSend) return undefined;
  // (Whoever turns them off has shown that they can sign in without one.)
  return s.emailConfirmed && s.emailUsed
    ? { text: 'Everyone can sign in with a code by email.', turn: 'off' }
    : { text: 'To turn off passwords, first sign in with a code by email.' };
}

/** The question before someone deletes their own account. */
export const DELETE_ACCOUNT = {
  title: 'Permanently delete your account?',
  text: 'Your books, notes and flashcards are deleted too. What you shared stays.',
  button: 'Delete account',
};

/** The question before passwords are turned off. It names everyone who couldn't sign in any more. */
export function passwordsOffWords(people: PersonOnServer[]) {
  const without = people.filter((p) => !p.removedAt && !p.emailConfirmed);
  return {
    title: 'Turn off passwords?',
    text: without.length
      ? `${namesOf(without)} won’t be able to sign in. Ask them to confirm their email first.`
      : 'Everyone will sign in with a code by email.',
    button: without.length ? 'Turn off anyway' : 'Turn off',
    /** For the request: the server refuses when there is someone else by then. */
    leaveOut: without.map((p) => p.id),
  };
}

/** "Pip", "Pip and Ada", "Pip, Ada, and Bo" */
function namesOf(people: { name: string }[]): string {
  const names = people.map((p) => p.name);
  const last = names.pop() ?? '';
  return names.length ? `${names.join(', ')}${names.length > 1 ? ',' : ''} and ${last}` : last;
}
