import Svg, { Circle, Path, Rect, Text as SvgText } from 'react-native-svg';

import { FONT_FAMILY } from './Text';

/**
 * Icons from the prototype (wiki: design/prototype/icons_and_build.py and the DS bundle's Icon set).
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
  chevronUp: [{ d: 'M6 14.5l6-6 6 6' }],
  back: [{ d: 'M14.5 6l-6 6 6 6' }],
  arrowUp: [{ d: 'M12 19V5M6 11l6-6 6 6' }],
  /** A clock with an arrow back round it: earlier chats. */
  history: [
    { d: 'M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5' },
    { d: 'M3.5 4v4.5H8' },
    { d: 'M12 7.5V12l3 2' },
  ],
  close: [{ d: 'M6 6l12 12' }, { d: 'M18 6L6 18' }],
  zoom: [
    { d: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z' },
    { d: 'M20 20l-4-4' },
    { d: 'M11 8.5v5M8.5 11h5' },
  ],
  search: [{ d: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z' }, { d: 'M20 20l-4-4' }],
  check: [{ d: 'M5 12.5l4.5 4.5L19 7' }],
  copy: [
    { rect: [9, 9, 12, 12, 2] },
    { d: 'M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5' },
  ],
  share: [
    { circle: [18, 5, 2.5] },
    { circle: [6, 12, 2.5] },
    { circle: [18, 19, 2.5] },
    { d: 'M8.2 10.7l7.6-4.4M8.2 13.3l7.6 4.4' },
  ],
  alert: [{ d: 'M12 4l9 16H3z' }, { d: 'M12 10v4' }, { d: 'M12 17h.01' }],
  info: [{ circle: [12, 12, 9] }, { d: 'M12 11v5' }, { d: 'M12 8h.01' }],
  server: [
    { rect: [4, 4, 16, 7, 2] },
    { rect: [4, 13, 16, 7, 2] },
    { d: 'M8 7.5h.01' },
    { d: 'M8 16.5h.01' },
  ],
  headphones: [
    { d: 'M4 17v-4a8 8 0 0 1 16 0v4' },
    { d: 'M4 15h3v5H5a1 1 0 0 1-1-1z' },
    { d: 'M20 15h-3v5h2a1 1 0 0 0 1-1z' },
  ],
  book: [
    { d: 'M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z' },
    { d: 'M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z' },
  ],
  people: [
    { circle: [9, 7, 4] },
    { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' },
    { d: 'M16 3.1a4 4 0 0 1 0 7.8M22 21v-2a4 4 0 0 0-3-3.9' },
  ],
  minus: [{ d: 'M5 12h14' }],
  person: [{ circle: [12, 8, 4] }, { d: 'M4.5 20.5a7.5 7.5 0 0 1 15 0' }],
  mail: [{ rect: [3, 5, 18, 14, 2] }, { d: 'M3.5 7.5l8.5 6 8.5-6' }],
  key: [{ circle: [8, 15.5, 4.5] }, { d: 'M11.2 12.3L20 3.5M16 7.5l3 3' }],
  play: [{ d: 'M7 4.5v15l12.5-7.5z', fill: true }],
  pause: [{ d: 'M8 5v14' }, { d: 'M16 5v14' }],
  skipPrev: [{ d: 'M18 19L8 12l10-7z', fill: true }, { d: 'M6 5v14' }],
  skipNext: [{ d: 'M6 5l10 7-10 7z', fill: true }, { d: 'M18 5v14' }],
  replay30: [{ d: 'M4.5 12a7.5 7.5 0 1 0 2.4-5.5' }, { d: 'M4.5 3.5V8H9' }],
  forward30: [{ d: 'M19.5 12a7.5 7.5 0 1 1-2.4-5.5' }, { d: 'M19.5 3.5V8H15' }],
  eye: [
    { d: 'M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z' },
    { circle: [12, 12, 3] },
  ],
  eyeOff: [
    { d: 'M4 4l16 16' },
    {
      d: 'M9.9 5.7A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.6 7.1C4 8.9 2.5 12 2.5 12s3.5 6.5 9.5 6.5a9.4 9.4 0 0 0 4.3-1',
    },
  ],
  logout: [
    { d: 'M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4' },
    { d: 'M10 16l-4-4 4-4' },
    { d: 'M6 12h10' },
  ],
  more: [
    { circle: [5.5, 12, 1.4], fill: true },
    { circle: [12, 12, 1.4], fill: true },
    { circle: [18.5, 12, 1.4], fill: true },
  ],
  plus: [{ d: 'M12 5v14M5 12h14' }],
  bookmark: [{ d: 'M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z' }],
  bookmarkFilled: [{ d: 'M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z', fill: true }],
  note: [
    { d: 'M5 4h14a1 1 0 0 1 1 1v10l-5 5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z' },
    { d: 'M15 20v-5h5M8 9h8' },
  ],
  pencil: [{ d: 'M4 20h4L18.6 9.4a2.1 2.1 0 0 0-3-3L5 17v3z' }, { d: 'M14 8l3 3' }],
  flag: [{ d: 'M5 21V4' }, { d: 'M5 4h13l-3 4.5 3 4.5H5' }],
  trash: [{ d: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3' }],
  folder: [
    {
      d: 'M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z',
    },
  ],
  quote: [{ d: 'M4 18v-5h5v5H4zM4 13c0-4 1.6-6.4 5-7.5M14 18v-5h5v5h-5zM14 13c0-4 1.6-6.4 5-7.5' }],
  download: [{ d: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14' }],
  phone: [{ rect: [7, 3, 10, 18, 2] }, { d: 'M11 18h2' }],
  cloud: [{ d: 'M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 17.8 8.5 4.5 4.5 0 0 1 17 18z' }],
  bars: [{ d: 'M6 18V11M10 18V6M14 18v-9M18 18v-5' }],
  moon: [{ d: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z' }],
  sort: [{ d: 'M4 7h16' }, { d: 'M7 12h10' }, { d: 'M10 17h4' }],
  filter: [{ d: 'M4 5h16l-6.2 7.4V18l-3.6 2v-7.6z' }],
  lock: [{ rect: [5, 11, 14, 9, 2] }, { d: 'M8 11V8a4 4 0 0 1 8 0v3' }],
  select: [
    { d: 'M20 11.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9' },
    { d: 'M8.5 11.5l3 3L20 6' },
  ],
  grid: [
    { rect: [4, 4, 6.5, 6.5, 1.5] },
    { rect: [13.5, 4, 6.5, 6.5, 1.5] },
    { rect: [4, 13.5, 6.5, 6.5, 1.5] },
    { rect: [13.5, 13.5, 6.5, 6.5, 1.5] },
  ],
  list: [{ d: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01' }],
  undo: [{ d: 'M9 14L4 9l5-5' }, { d: 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11' }],
  file: [{ d: 'M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z' }, { d: 'M14 3v5h5' }],
  openBook: [
    { d: 'M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z' },
    { d: 'M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z' },
  ],
  scan: [{ d: 'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3' }, { d: 'M18 3v4h-4M6 21v-4h4' }],
  /** Audio waveform (prototype WAVE): making an audiobook. */
  wave: [{ d: 'M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2' }],
  /** Two arrows round a circle (prototype SYNC): read-along ready. */
  sync: [
    { d: 'M4 12a8 8 0 0 1 13.7-5.6L20 8.5' },
    { d: 'M20 4v4.5h-4.5' },
    { d: 'M20 12a8 8 0 0 1-13.7 5.6L4 15.5' },
    { d: 'M4 20v-4.5h4.5' },
  ],
  stop: [{ rect: [6, 6, 12, 12, 2] }],
  /** Ask Carrel, as on the web */
  sparkles: [
    {
      d: 'M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z',
    },
    { d: 'M20 2v4M22 4h-4' },
    { circle: [4, 20, 2] },
  ],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

export function Icon({
  name,
  size = 24,
  color,
  strokeWidth = 1.5,
  seconds = 30,
}: {
  /** On the skip icons. */
  seconds?: number;
  name: IconName;
  size?: number;
  color: string;
  strokeWidth?: number;
}) {
  const shapes: Shape[] = ICONS[name];
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {shapes.map((s, i) => {
        const fill = s.fill ? color : 'none';
        if ('d' in s) return <Path key={i} d={s.d} fill={fill} />;
        if ('circle' in s)
          return <Circle key={i} cx={s.circle[0]} cy={s.circle[1]} r={s.circle[2]} fill={fill} />;
        return (
          <Rect
            key={i}
            x={s.rect[0]}
            y={s.rect[1]}
            width={s.rect[2]}
            height={s.rect[3]}
            rx={s.rect[4]}
            fill={fill}
          />
        );
      })}
      {name === 'replay30' || name === 'forward30' ? (
        <SvgText
          x={12}
          y={15.2}
          textAnchor="middle"
          fontSize={7.5}
          fontWeight="700"
          fontFamily={FONT_FAMILY}
          stroke="none"
          fill={color}
        >
          {seconds}
        </SvgText>
      ) : null}
    </Svg>
  );
}
