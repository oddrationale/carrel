import {
  CITE_SCHEME,
  inlineText,
  parseMarkdown,
  quotesIn,
  type MdBlock,
  type MdInline,
} from '@carrel/client';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { Linking, Platform, View } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Text } from './Text';

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

type OnCite = (code: string, quotes: string[]) => void;
/** Opens a citation; without it (outside the librarian) a citation is plain words. */
const Cite = createContext<OnCite | undefined>(undefined);
/** The paragraph a citation is in: what it quotes gets underlined in the book. */
const Around = createContext('');

/**
 * Summaries and notes in Markdown, drawn with native Text (no HTML, no WebView): headings,
 * paragraphs, nested lists, quotes, code, rules, and inline strong, emphasis, code and links.
 */
export function Markdown({ source, onCite }: { source: string; onCite?: OnCite }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <Cite.Provider value={onCite}>
      <Blocks blocks={blocks} />
    </Cite.Provider>
  );
}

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
        <Around.Provider value={inlineText(b.c)}>
          <Text>
            <Inlines c={b.c} />
          </Text>
        </Around.Provider>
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
        if (x.href.startsWith(CITE_SCHEME))
          return (
            <Citation key={i} code={x.href.slice(CITE_SCHEME.length)} label={inlineText(x.c)} />
          );
        return (
          <Text
            key={i}
            accessibilityRole="link"
            tone="primary"
            style={{ textDecorationLine: 'underline' }}
            onPress={() => void Linking.openURL(x.href).catch(() => {})}
          >
            <Inlines c={x.c} />
          </Text>
        );
    }
  });
}

/** A span rather than a view, so it wraps with the sentence it belongs to. */
function Citation({ code, label }: { code: string; label: string }) {
  const { colors } = useTheme();
  const onCite = useContext(Cite);
  const around = useContext(Around);
  if (!onCite) return label;
  return (
    <Text
      variant="caption"
      accessibilityRole="link"
      accessibilityHint="Opens the book there"
      onPress={() => onCite(code, quotesIn(around))}
      style={{ backgroundColor: colors.tonal, color: colors.primary, fontWeight: '500' }}
    >
      {`\u00a0${label}\u00a0`}
    </Text>
  );
}
