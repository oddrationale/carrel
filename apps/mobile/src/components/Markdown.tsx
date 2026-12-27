import { parseMarkdown, type MdBlock, type MdInline } from '@carrel/client';
import { createContext, type ReactNode, use, useMemo } from 'react';
import { Linking, Platform, View } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Text } from './Text';

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

/**
 * Summaries and notes in Markdown, drawn with native Text (no HTML, no WebView): headings,
 * paragraphs, nested lists, quotes, code, rules, and inline strong, emphasis, code and links.
 */
export function Markdown({ source, link = OutsideLink }: { source: string; link?: LinkOf }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <LinkContext value={link}>
      <Blocks blocks={blocks} />
    </LinkContext>
  );
}

type LinkOf = (props: { href: string; children: ReactNode }) => ReactNode;

export function TextLink({ onPress, children }: { onPress: () => void; children: ReactNode }) {
  return (
    <Text
      accessibilityRole="link"
      tone="primary"
      style={{ textDecorationLine: 'underline' }}
      onPress={onPress}
    >
      {children}
    </Text>
  );
}
export function OutsideLink({ href, children }: { href: string; children: ReactNode }) {
  return <TextLink onPress={() => void Linking.openURL(href).catch(() => {})}>{children}</TextLink>;
}
const LinkContext = createContext<LinkOf>(OutsideLink);

function Blocks({ blocks }: { blocks: MdBlock[] }) {
  return (
    <View className="gap-3">
      {blocks.map((b, i) => (
        <Block key={i} b={b} />
      ))}
    </View>
  );
}

function Block({ b }: { b: MdBlock }) {
  const { colors } = useTheme();
  switch (b.t) {
    case 'h':
      return (
        <Text
          variant={b.level === 1 ? 'title' : b.level === 2 ? 'heading' : 'body-strong'}
          accessibilityRole="header"
          className={b.level <= 2 ? 'pt-2' : 'pt-1'}
        >
          <Inlines c={b.c} />
        </Text>
      );
    case 'p':
      return (
        <Text>
          <Inlines c={b.c} />
        </Text>
      );
    case 'list':
      return (
        <View className="gap-1.5">
          {b.items.map((item, i) => (
            <View key={i} className="flex-row gap-2">
              <Text muted style={{ minWidth: b.ordered ? 22 : 12 }}>
                {b.ordered ? `${b.start + i}.` : '•'}
              </Text>
              <View className="min-w-0 flex-1">
                <Blocks blocks={item} />
              </View>
            </View>
          ))}
        </View>
      );
    case 'quote':
      return (
        <View className="border-l-2 pl-3" style={{ borderColor: colors.outline }}>
          <Blocks blocks={b.c} />
        </View>
      );
    case 'code':
      return (
        <View className="rounded-md bg-surface-2 px-3 py-2">
          <Text variant="caption" style={{ fontFamily: MONO }}>
            {b.v}
          </Text>
        </View>
      );
    case 'hr':
      return <View className="my-1 border-t border-border" />;
  }
}

function Inlines({ c }: { c: MdInline[] }): ReactNode {
  const { colors } = useTheme();
  const Link = use(LinkContext);
  return c.map((x, i) => {
    switch (x.t) {
      case 'text':
        return x.v;
      case 'br':
        return '\n';
      case 'strong':
        return (
          <Text key={i} style={{ fontWeight: '600' }}>
            <Inlines c={x.c} />
          </Text>
        );
      case 'em':
        return (
          <Text key={i} style={{ fontStyle: 'italic' }}>
            <Inlines c={x.c} />
          </Text>
        );
      case 'code':
        return (
          <Text key={i} style={{ fontFamily: MONO, backgroundColor: colors['surface-2'] }}>
            {x.v}
          </Text>
        );
      case 'link':
        return (
          <Link key={i} href={x.href}>
            <Inlines c={x.c} />
          </Link>
        );
    }
  });
}
