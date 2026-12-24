import { useRef, useState, type ComponentRef } from 'react';
import { View, type GestureResponderEvent } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Text } from './Text';

export const LETTER_STRIP_WIDTH = 24;
const LETTER = 17;
const MARGIN = 12;

/** The room it needs. */
export const letterStripHeight = (letters: number) => letters * LETTER + 2 * MARGIN;

/**
 * The letters down the right edge of a long list: tap one, or slide along them, to jump there. Screen
 * readers skip it; they have headings and search.
 */
export function LetterStrip({
  letters,
  low,
  onLetter,
}: {
  letters: string[];
  /** At the foot of the list, where what is above the books doesn't reach. */
  low?: boolean;
  onLetter: (letter: string) => void;
}) {
  const { colors } = useTheme();
  const [active, setActive] = useState<string | null>(null);
  const last = useRef<string | null>(null);
  const top = useRef(0);
  const box = useRef<ComponentRef<typeof View>>(null);
  const pick = (e: GestureResponderEvent) => {
    const i = Math.floor((e.nativeEvent.pageY - top.current) / LETTER);
    const l = letters[Math.max(0, Math.min(letters.length - 1, i))];
    if (!l || l === last.current) return;
    last.current = l;
    setActive(l);
    onLetter(l);
  };
  const end = () => {
    last.current = null;
    setActive(null);
  };
  return (
    <View
      pointerEvents="box-none"
      importantForAccessibility="no-hide-descendants"
      style={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        right: 0,
        justifyContent: low ? 'flex-end' : 'center',
        paddingBottom: low ? MARGIN : 0,
      }}
    >
      {active ? (
        <View
          pointerEvents="none"
          className="absolute h-16 w-16 items-center justify-center self-center rounded-full"
          style={{ right: LETTER_STRIP_WIDTH + 24, backgroundColor: colors.inverse }}
        >
          <Text variant="title" tone="none" style={{ color: colors['on-inverse'] }}>
            {active}
          </Text>
        </View>
      ) : null}
      <View
        ref={box}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(e) => {
          const { pageY } = e.nativeEvent;
          e.persist();
          box.current?.measureInWindow((_x, y) => {
            // Without a measured place (never seen), the first letter is where the finger is.
            top.current = Number.isFinite(y) ? y : pageY;
            pick(e);
          });
        }}
        onResponderMove={pick}
        onResponderRelease={end}
        onResponderTerminate={end}
        style={{ width: LETTER_STRIP_WIDTH, alignItems: 'center' }}
      >
        {letters.map((l) => (
          <Text
            key={l}
            allowFontScaling={false}
            variant="label"
            tone={l === active ? 'primary' : 'muted'}
            style={{ height: LETTER, lineHeight: LETTER, fontSize: 11 }}
          >
            {l}
          </Text>
        ))}
      </View>
    </View>
  );
}
