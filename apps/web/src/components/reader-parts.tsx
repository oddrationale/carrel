import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { ReaderTheme } from '@carrel/reader';

/** What the EPUB reader and the PDF reader have in common. */
export const PALETTE: Record<
  ReaderTheme,
  { bg: string; ink: string; muted: string; border: string; tonal: string; surface: string }
> = {
  light: {
    bg: '#fafaf9',
    ink: '#1c1c1a',
    muted: '#62625d',
    border: '#e4e4e0',
    tonal: '#e3f1ec',
    surface: '#ffffff',
  },
  sepia: {
    bg: '#f4ecd8',
    ink: '#4a3b2a',
    muted: '#7a6a55',
    border: '#e2d6bb',
    tonal: '#e8dfc6',
    surface: '#faf4e6',
  },
  dark: {
    bg: '#111113',
    ink: '#ededec',
    muted: '#a1a1a6',
    border: '#2c2c31',
    tonal: '#16302a',
    surface: '#1b1b1f',
  },
};
export type Pal = (typeof PALETTE)['light'];

export function Drawer({
  pal,
  title,
  onClose,
  children,
}: {
  pal: Pal;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = ref.current;
    const opener = document.activeElement as HTMLElement | null;
    const first = panel?.querySelector<HTMLElement>('input, [aria-current="true"], button');
    first?.focus();
    // Closing gives the focus back to what opened the panel, unless they have gone elsewhere.
    return () => {
      const at = document.activeElement;
      if (at === document.body || panel?.contains(at)) opener?.focus();
    };
  }, []);
  return (
    <>
      <div className="absolute inset-0 z-20 bg-black/20 md:hidden" onClick={onClose} aria-hidden />
      <aside
        ref={ref}
        id="reader-panel"
        className="absolute top-0 right-0 bottom-0 z-30 flex w-full max-w-[400px] flex-col shadow-[var(--shadow-sheet)]"
        style={{ background: pal.surface, borderLeft: `1px solid ${pal.border}`, color: pal.ink }}
        role="dialog"
        aria-label={title}
      >
        <div className="flex h-14 flex-none items-center justify-between pr-2 pl-5">
          <h2 className="truncate text-heading">{title}</h2>
          <button
            type="button"
            className="iconbtn"
            style={{ color: pal.ink }}
            onClick={onClose}
            aria-label="Close"
          >
            <X size={22} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-4">{children}</div>
      </aside>
    </>
  );
}

export function ThemeChoice({
  pal,
  theme,
  label,
  className = '',
  onTheme,
}: {
  pal: Pal;
  theme: ReaderTheme;
  label: string;
  className?: string;
  onTheme: (t: ReaderTheme) => void;
}) {
  return (
    <div className={className}>
      <p className="text-group-label" style={{ color: pal.muted }}>
        {label}
      </p>
      <div className="mt-2 grid grid-cols-3 gap-2" role="radiogroup" aria-label={label}>
        {(['light', 'sepia', 'dark'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={theme === t}
            onClick={() => onTheme(t)}
            className="flex h-16 flex-col items-center justify-center gap-1 rounded-[12px] text-caption font-medium"
            style={{
              background: PALETTE[t].bg,
              color: PALETTE[t].ink,
              boxShadow:
                theme === t
                  ? '0 0 0 2px var(--color-primary)'
                  : `inset 0 0 0 1px ${PALETTE[t].border === pal.bg ? '#888' : PALETTE[t].border}`,
            }}
          >
            <span className="font-reader text-[18px] leading-6">Aa</span>
            {t === 'light' ? 'Light' : t === 'sepia' ? 'Sepia' : 'Dark'}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A button in the reader's bar. The page can be dark while the app is light, so it goes by the page. */
export const barButton = (pal: Pal, pressed = false) => ({
  color: pal.ink,
  ...(pressed && { background: pal.tonal }),
});
