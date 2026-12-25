import type { Locator, Page } from 'playwright-core';
import { expect } from 'vite-plus/test';

/** Where the middle of it is, once the dialog it is in has come in. */
async function middle(on: Locator) {
  await expect
    .poll(() =>
      on.evaluate(
        () =>
          document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity)
            .length,
      ),
    )
    .toBe(0);
  const { x, y, width, height } = (await on.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}

/** Puts a finger on it, and answers how to lift it. (With one, the browser makes the whole click when it's lifted.) */
export async function hold(page: Page, on: Locator) {
  const touchPoints = [await middle(on)];
  const finger = await page.context().newCDPSession(page);
  await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
  return () => finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** Every way to press a button, once. */
export const WAYS: Record<string, (page: Page, on: Locator) => Promise<unknown>> = {
  mouse: (_, on) => on.click(),
  touch: async (page, on) => (await hold(page, on))(),
  pen: async (page, on) => {
    const at = {
      ...(await middle(on)),
      button: 'left',
      clickCount: 1,
      pointerType: 'pen',
    } as const;
    const pen = await page.context().newCDPSession(page);
    await pen.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
    await pen.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
  },
  Enter: (_, on) => on.press('Enter'),
  Space: (_, on) => on.press('Space'),
  // As from a screen reader or by voice: no pointer, no key.
  'a click alone': (_, on) => on.evaluate((button: HTMLElement) => button.click()),
};
