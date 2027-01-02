import { logo } from '@carrel/ui-tokens';
import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement> & { size?: number };

function base({ size = 24, ...rest }: P) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    ...rest,
  };
}

export function Replay({ seconds, ...p }: P & { seconds: number }) {
  return (
    <svg {...base(p)}>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5" />
      <path d="M4.5 3.5V8H9" />
      <text
        x="12"
        y="15.2"
        textAnchor="middle"
        fontSize="7.5"
        fontWeight="700"
        stroke="none"
        fill="currentColor"
        fontFamily="Instrument Sans Variable, Instrument Sans, sans-serif"
      >
        {seconds}
      </text>
    </svg>
  );
}

export function Forward({ seconds, ...p }: P & { seconds: number }) {
  return (
    <svg {...base(p)}>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5" />
      <path d="M19.5 3.5V8H15" />
      <text
        x="12"
        y="15.2"
        textAnchor="middle"
        fontSize="7.5"
        fontWeight="700"
        stroke="none"
        fill="currentColor"
        fontFamily="Instrument Sans Variable, Instrument Sans, sans-serif"
      >
        {seconds}
      </text>
    </svg>
  );
}

/** Library tab glyph from the prototype (three spines and a leaning one). */
export function LibraryGlyph(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M16 6l4 14" />
      <path d="M12 6v14" />
      <path d="M8 8v12" />
      <path d="M4 4v16" />
    </svg>
  );
}

export function PlayGlyph(p: P) {
  return (
    <svg {...base(p)} fill="currentColor" stroke="none">
      <path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11.04-6.86a1 1 0 0 0 0-1.72L9.5 4.28A1 1 0 0 0 8 5.14z" />
    </svg>
  );
}

export function PauseGlyph(p: P) {
  return (
    <svg {...base(p)} fill="currentColor" stroke="none">
      <rect x="6" y="4.5" width="4" height="15" rx="1.2" />
      <rect x="14" y="4.5" width="4" height="15" rx="1.2" />
    </svg>
  );
}

export function SkipPrev(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M18 19L8 12l10-7z" />
      <path d="M6 5v14" />
    </svg>
  );
}

export function SkipNext(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M6 5l10 7-10 7z" />
      <path d="M18 5v14" />
    </svg>
  );
}

/** The study nook, either on its tile or tinted for the wordmark. */
export function LogoMark({ size = 28, tile = false }: { size?: number; tile?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={tile ? '0 0 512 512' : '100 123 312 280'}
      role={tile ? 'img' : undefined}
      aria-label={tile ? 'Carrel' : undefined}
      aria-hidden={tile ? undefined : true}
    >
      {tile && <rect width={512} height={512} rx={117} fill={logo.tile} />}
      {logo.parts.map(({ d, fill }, i) => (
        <path key={d} d={d} fill={tile ? fill : i < 2 ? 'currentColor' : 'var(--color-primary)'} />
      ))}
    </svg>
  );
}

export function Wordmark({ size = 28 }: { size?: number }) {
  return (
    <span
      className="inline-flex items-center gap-2"
      style={{ fontSize: size * 0.82, lineHeight: 1 }}
    >
      <LogoMark size={size} />
      <span style={{ fontWeight: 600, letterSpacing: '-0.02em' }}>Carrel</span>
    </span>
  );
}
