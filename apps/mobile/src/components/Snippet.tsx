import { splitMarks } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

import { Text, type TextProps } from './Text';

/** A server search snippet with its <mark> hits emphasised (600 weight, 2dp accent underline). */
export function Snippet({
  html,
  ellipsis = true,
  ...rest
}: { html: string; ellipsis?: boolean } & TextProps) {
  const { colors } = useTheme();
  const parts = splitMarks(html);
  return (
    <Text {...rest}>
      {ellipsis ? '…' : ''}
      {parts.map((p, i) =>
        p.mark ? (
          <Text
            key={i}
            style={{
              fontWeight: '600',
              textDecorationLine: 'underline',
              textDecorationColor: colors.primary,
              color: colors.text,
            }}
          >
            {p.text}
          </Text>
        ) : (
          p.text
        ),
      )}
      {ellipsis ? '…' : ''}
    </Text>
  );
}
