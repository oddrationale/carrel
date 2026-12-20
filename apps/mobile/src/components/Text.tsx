import { type, type TypeName } from '@carrel/ui-tokens';
import {
  Platform,
  Text as RNText,
  type TextProps as RNTextProps,
  type TextStyle,
} from 'react-native';

/** Android registers the embedded family as "InstrumentSans" (app.config.ts); iOS uses the PostScript family. */
export const FONT_FAMILY = Platform.select({ ios: 'Instrument Sans', default: 'InstrumentSans' });

const STYLES = Object.fromEntries(
  Object.entries(type).map(([name, t]) => [
    name,
    {
      fontFamily: t.family === 'reader' ? 'serif' : FONT_FAMILY,
      fontSize: t.fontSize,
      lineHeight: t.lineHeight,
      fontWeight: String(t.fontWeight) as TextStyle['fontWeight'],
      letterSpacing: t.letterSpacingEm * t.fontSize,
      fontVariant: t.tabularNums ? (['tabular-nums'] as TextStyle['fontVariant']) : undefined,
      includeFontPadding: false,
    } satisfies TextStyle,
  ]),
) as Record<TypeName, TextStyle>;

const TONES = {
  default: 'text-text',
  muted: 'text-text-muted',
  primary: 'text-primary',
  danger: 'text-danger',
  warning: 'text-warning',
  'on-primary-fill': 'text-on-primary-fill',
  'on-inverse': 'text-on-inverse',
  /** No colour class: set it yourself with className. */
  none: '',
} as const;
export type TextTone = keyof typeof TONES;

export interface TextProps extends RNTextProps {
  /** Type scale step from @carrel/ui-tokens. Default: body. */
  variant?: TypeName;
  /** Theme colour. Default: text. */
  tone?: TextTone;
  /** Shorthand for tone="muted". */
  muted?: boolean;
  className?: string;
}

/** Text in Instrument Sans on the Carrel type scale, coloured from the theme. */
export function Text({ variant = 'body', tone, muted, className, style, ...rest }: TextProps) {
  const t = TONES[tone ?? (muted ? 'muted' : 'default')];
  return (
    <RNText
      {...rest}
      className={`${t} ${className ?? ''}`.trim()}
      style={[STYLES[variant], style]}
    />
  );
}
