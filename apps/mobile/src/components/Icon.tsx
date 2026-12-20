import Svg, { Circle, Path, Rect, Text as SvgText } from 'react-native-svg';

import { FONT_FAMILY } from './Text';

/**
 * Icons from the prototype (docs/design/prototype/icons_and_build.py and the DS bundle's Icon set).
 * 24×24 grid, 1.5 stroke, round caps — drawn with react-native-svg.
 */
type Shape =
  | { d: string; fill?: boolean }
  | { circle: [number, number, number]; fill?: boolean }
  | { rect: [number, number, number, number, number]; fill?: boolean };

const ICONS = {
  library: [{ d: 'M16 6l4 14' }, { d: 'M12 6v14' }, { d: 'M8 8v12' }, { d: 'M4 4v16' }],
  study: [{ rect: [3, 7, 14, 12, 2] }, { d: 'M7 4h11a3 3 0 0 1 3 3v9' }],
  settings: [
    {
      d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    },
    { circle: [12, 12, 3] },
  ],
  chevronRight: [{ d: 'M9.5 6l6 6-6 6' }],
  chevronDown: [{ d: 'M6 9.5l6 6 6-6' }],
  back: [{ d: 'M14.5 6l-6 6 6 6' }],
  close: [{ d: 'M6 6l12 12' }, { d: 'M18 6L6 18' }],
  search: [{ d: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z' }, { d: 'M20 20l-4-4' }],
  check: [{ d: 'M5 12.5l4.5 4.5L19 7' }],
  alert: [{ d: 'M12 4l9 16H3z' }, { d: 'M12 10v4' }, { d: 'M12 17h.01' }],
  info: [{ circle: [12, 12, 9] }, { d: 'M12 11v5' }, { d: 'M12 8h.01' }],
  server: [{ rect: [4, 4, 16, 7, 2] }, { rect: [4, 13, 16, 7, 2] }, { d: 'M8 7.5h.01' }, { d: 'M8 16.5h.01' }],
  headphones: [{ d: 'M4 17v-4a8 8 0 0 1 16 0v4' }, { d: 'M4 15h3v5H5a1 1 0 0 1-1-1z' }, { d: 'M20 15h-3v5h2a1 1 0 0 0 1-1z' }],
  book: [{ d: 'M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z' }, { d: 'M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z' }],
  play: [{ d: 'M7 4.5v15l12.5-7.5z', fill: true }],
  pause: [{ d: 'M8 5v14' }, { d: 'M16 5v14' }],
  skipPrev: [{ d: 'M18 19L8 12l10-7z', fill: true }, { d: 'M6 5v14' }],
  skipNext: [{ d: 'M6 5l10 7-10 7z', fill: true }, { d: 'M18 5v14' }],
  replay30: [{ d: 'M4.5 12a7.5 7.5 0 1 0 2.4-5.5' }, { d: 'M4.5 3.5V8H9' }],
  forward30: [{ d: 'M19.5 12a7.5 7.5 0 1 1-2.4-5.5' }, { d: 'M19.5 3.5V8H15' }],
  eye: [{ d: 'M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z' }, { circle: [12, 12, 3] }],
  eyeOff: [{ d: 'M4 4l16 16' }, { d: 'M9.9 5.7A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.6 7.1C4 8.9 2.5 12 2.5 12s3.5 6.5 9.5 6.5a9.4 9.4 0 0 0 4.3-1' }],
  logout: [{ d: 'M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4' }, { d: 'M10 16l-4-4 4-4' }, { d: 'M6 12h10' }],
  sparkle: [
    { d: 'M10.5 3.5l1.7 4.8 4.8 1.7-4.8 1.7-1.7 4.8-1.7-4.8L4 10l4.8-1.7z' },
    { d: 'M18 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z' },
  ],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 24, color, strokeWidth = 1.5 }: { name: IconName; size?: number; color: string; strokeWidth?: number }) {
  const shapes: Shape[] = ICONS[name];
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {shapes.map((s, i) => {
        const fill = s.fill ? color : 'none';
        if ('d' in s) return <Path key={i} d={s.d} fill={fill} />;
        if ('circle' in s) return <Circle key={i} cx={s.circle[0]} cy={s.circle[1]} r={s.circle[2]} fill={fill} />;
        return <Rect key={i} x={s.rect[0]} y={s.rect[1]} width={s.rect[2]} height={s.rect[3]} rx={s.rect[4]} fill={fill} />;
      })}
      {name === 'replay30' || name === 'forward30' ? (
        <SvgText x={12} y={15.2} textAnchor="middle" fontSize={7.5} fontWeight="700" fontFamily={FONT_FAMILY} stroke="none" fill={color}>
          30
        </SvgText>
      ) : null}
    </Svg>
  );
}
