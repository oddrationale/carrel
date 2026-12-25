import { logo } from '@carrel/ui-tokens';
import Svg, { Path, Rect } from 'react-native-svg';

/** The study nook on its tile. */
export function Logo({ size = 56 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 512 512" accessibilityLabel="Carrel">
      <Rect width={512} height={512} rx={117} fill={logo.tile} />
      {logo.parts.map((part) => (
        <Path key={part.d} {...part} />
      ))}
    </Svg>
  );
}
