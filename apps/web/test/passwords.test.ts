import { passwordsLine, passwordsOffWords, type PersonOnServer } from '@carrel/shared';
import { expect, it } from 'vite-plus/test';

const settings = {
  email: 'jo@example.test',
  emailConfirmed: true,
  emailUsed: true,
  owner: true,
  canSend: true,
  passwords: true,
  passwordsOff: false,
};
const person = (name: string, over: Partial<PersonOnServer> = {}) =>
  ({ id: name.toLowerCase(), name, emailConfirmed: true, ...over }) as PersonOnServer;

it('offers to turn passwords off only to who runs the server and has signed in without one', () => {
  expect(passwordsLine(settings)?.turn).toBe('off');
  for (const over of [{ emailUsed: false }, { emailConfirmed: false }]) {
    const line = passwordsLine({ ...settings, ...over });
    expect(line?.text).toMatch(/first sign in with a code by email/);
    expect(line?.turn).toBeUndefined();
  }
  expect(passwordsLine({ ...settings, owner: false })).toBeUndefined();
  expect(passwordsLine({ ...settings, canSend: false })).toBeUndefined();
});

it('says that they are off, and lets only who runs the server turn them on', () => {
  const off = { ...settings, passwords: false, passwordsOff: true };
  expect(passwordsLine(off)?.turn).toBe('on');
  expect(passwordsLine({ ...off, owner: false })).toMatchObject({ turn: undefined });
  expect(passwordsLine({ ...off, passwords: true, canSend: false })?.text).toMatch(
    /Passwords still work/,
  );
});

it('names everyone who couldn’t sign in any more, before the button', () => {
  expect(passwordsOffWords([person('Jo')])).toMatchObject({ button: 'Turn off', leaveOut: [] });
  const words = passwordsOffWords([
    person('Jo'),
    person('Sam', { emailConfirmed: false }),
    person('Lee', { emailConfirmed: false }),
    person('Pip', { emailConfirmed: false }),
    person('Kit', { emailConfirmed: false, removedAt: '2026-01-01T00:00:00.000Z' }),
  ]);
  expect(words.warning).toMatch(/^Sam, Lee, and Pip won’t be able to sign in\./);
  expect(words).toMatchObject({ button: 'Turn off anyway', leaveOut: ['sam', 'lee', 'pip'] });
});
