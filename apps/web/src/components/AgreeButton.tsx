import { useRef, type ButtonHTMLAttributes } from 'react';

/**
 * A button that says yes to what is on screen. `to` is all that its yes depends on. A press counts when it began on
 * this button and all of that is still the same: a list can change under the finger, and a button that was off can be
 * on by the time it lifts. A click that no pointer made (from the keyboard, by voice, by a screen reader) has no
 * beginning, and is for what is there now.
 *
 * Its action does what its words say, whatever has changed since they were drawn: ticks or unticks, and never toggles.
 */
export function AgreeButton({
  to,
  onAgree,
  ...button
}: Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'type' | 'onClick' | 'onPointerDown' | 'onPointerCancel' | 'onKeyDown'
> & { to: readonly unknown[]; onAgree: () => void }) {
  const began = useRef<readonly unknown[]>(undefined);
  return (
    <button
      type="button"
      {...button}
      // (Some browsers tell a button that is off of the press all the same.)
      onPointerDown={() => void (began.current = button.disabled ? undefined : to)}
      onPointerCancel={() => void (began.current = undefined)}
      // A key that is held down is one yes, not one after the other.
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
      }}
      onClick={(e) => {
        const on = began.current;
        began.current = undefined;
        if (e.detail > 0 && !(on && on.length === to.length && on.every((x, i) => x === to[i])))
          return;
        onAgree();
      }}
    />
  );
}
