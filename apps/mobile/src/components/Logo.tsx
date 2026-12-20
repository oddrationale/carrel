import Svg, { Path, Rect } from 'react-native-svg';

const MARK_C = 'M35 12H20a7 7 0 0 0-7 7v10a7 7 0 0 0 7 7h15';

/** The Carrel mark (DS `Logo`): a nook (the C) holding a 2:3 cover. variant "icon" = white mark on the green tile. */
export function Logo({
  size = 56,
  variant = 'icon',
  color = '#1c1c1a',
  accent = '#1d6b57',
}: {
  size?: number;
  variant?: 'icon' | 'mark';
  color?: string;
  accent?: string;
}) {
  if (variant === 'mark') {
    return (
      <Svg width={size} height={size} viewBox="10 10 28 28" accessibilityLabel="Carrel">
        <Path
          d={MARK_C}
          fill="none"
          stroke={color}
          strokeWidth={4}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Rect x={21} y={18} width={8} height={12} rx={1.5} fill={accent} />
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" accessibilityLabel="Carrel">
      <Rect width={48} height={48} rx={11} fill="#1d6b57" />
      <Path
        d={MARK_C}
        fill="none"
        stroke="#ffffff"
        strokeWidth={4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Rect x={21} y={18} width={8} height={12} rx={1.5} fill="#ffffff" />
    </Svg>
  );
}
