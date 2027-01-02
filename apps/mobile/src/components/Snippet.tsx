import { splitMarks } from '@/lib/format';
import { useTheme } from '@/theme/ThemeProvider';

import { Text, type TextProps } from './Text';

export type SnippetText = string | { text: string; mark: boolean }[];

/**
 * Words around a search hit, with the hit emphasised (600 weight, 2dp accent underline): a server's snippet with its
 * <mark>s, or its parts.
 */
export function Snippet({
  html,
  ellipsis = true,
  ...rest
}: { html: SnippetText; ellipsis?: boolean } & TextProps) {
  const { colors } = useTheme();
  const parts = typeof html === 'string' ? splitMarks(html) : html;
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
