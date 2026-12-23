/**
 * What only iPhones and iPads need. Everything here does nothing in other browsers: the `ios` class on
 * <html> switches on the matching rules in styles.css.
 */

/** Any browser on an iPhone or iPad (they are all WebKit). iPads say they are Macs, but Macs have no touch. */
export function detectIOS(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): boolean {
  return (
    /iPhone|iPad|iPod/.test(nav.userAgent) ||
    (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1)
  );
}

export const isIOS = typeof navigator !== 'undefined' && detectIOS(navigator);

/** Opened from the home screen, without the browser around it. */
export const isStandalone =
  typeof window !== 'undefined' &&
  ((navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches);

/** Safari itself, whose menus the steps for adding to the home screen describe. */
export const isIOSSafari =
  isIOS &&
  /Version\/[\d.]+.*Safari\//.test(navigator.userAgent) &&
  !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA\//.test(navigator.userAgent);

/**
 * iOS lays its keyboard over the page instead of making the page shorter, so a sheet at the bottom ends
 * up behind it. These say which part of the page can be seen; `.dialog-backdrop` fills just that.
 */
function followKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement.style;
  const update = () => {
    const zoomed = vv.scale > 1.05;
    const below = window.innerHeight - vv.height - vv.offsetTop;
    // (Less than this is a toolbar coming or going, not a keyboard.)
    const keyboard = !zoomed && window.innerHeight - vv.height > 120;
    root.setProperty('--seen-top', keyboard ? `${Math.max(0, vv.offsetTop)}px` : '0px');
    root.setProperty('--seen-bottom', keyboard ? `${Math.max(0, below)}px` : '0px');
    document.documentElement.classList.toggle('keyboard', keyboard);
  };
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
}

/**
 * The colour behind the clock and the battery. iOS takes it from the page's background or from
 * theme-color, depending on its version. Without a colour it goes back to the app's own.
 */
export function setStatusBarColor(color?: string) {
  if (!isIOS) return;
  document.documentElement.style.background = color ?? '';
  document.body.style.background = color ?? '';
  const dark = document.documentElement.classList.contains('dark');
  const value = color ?? (dark ? '#111113' : '#fafaf9');
  for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
    m.content = value;
}

export function setUpIOS() {
  if (!isIOS) return;
  document.documentElement.classList.add('ios');
  followKeyboard();
  setStatusBarColor();
}
