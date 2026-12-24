import { useState } from 'react';
import { FlatList, Pressable, View, useWindowDimensions } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';

import { Button } from './Button';
import { Sheet } from './Sheet';
import { SwitchVisual } from './Switch';
import { Text } from './Text';
import { TextField } from './TextField';

export type PdfFit = 'width' | 'page';

export interface PdfTocItem {
  label: string;
  href: string;
  level: number;
  /** Not known at once, or never, for an entry that leads nowhere. */
  page?: number;
}

/** The contents list of a PDF, and going to a page by its number. */
export function PdfContentsSheet({
  visible,
  onClose,
  toc,
  page,
  pageCount,
  onPage,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  toc: PdfTocItem[] | null;
  page: number | undefined;
  pageCount: number | undefined;
  onPage: (page: number) => void;
  onPick: (href: string) => void;
}) {
  const { height } = useWindowDimensions();
  const [text, setText] = useState('');
  let current = -1;
  toc?.forEach((item, i) => {
    if (item.page !== undefined && page !== undefined && item.page <= page) current = i;
  });
  const wanted = Number.parseInt(text, 10);
  const go = () => {
    if (!pageCount || !(wanted >= 1)) return;
    setText('');
    onPage(Math.min(wanted, pageCount));
  };
  return (
    <Sheet visible={visible} onClose={onClose} title="Contents">
      {pageCount ? (
        <View className="flex-row items-end gap-3 px-6 pb-3">
          <View className="flex-1">
            <TextField
              label={`Go to page (1 to ${pageCount})`}
              value={text}
              onChangeText={(t) => setText(t.replace(/\D/g, '').slice(0, 6))}
              onSubmitEditing={go}
              keyboardType="number-pad"
              returnKeyType="go"
              placeholder={page ? String(page) : undefined}
            />
          </View>
          <View className="h-14 justify-center">
            <Button label="Go" onPress={go} disabled={!(wanted >= 1)} />
          </View>
        </View>
      ) : null}
      <FlatList
        style={{ maxHeight: height * 0.5 }}
        data={toc ?? []}
        keyExtractor={(t) => t.href}
        keyboardShouldPersistTaps="handled"
        extraData={current}
        ListEmptyComponent={
          <Text muted className="px-6 py-2">
            {toc ? 'This PDF has no table of contents.' : 'Loading the contents…'}
          </Text>
        }
        renderItem={({ item, index }) => {
          const on = index === current;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={item.page ? `${item.label}, page ${item.page}` : item.label}
              accessibilityState={{ selected: on }}
              onPress={() => onPick(item.href)}
              className="min-h-12 flex-row items-center gap-3 py-2 pr-6"
              style={{ paddingLeft: 24 + Math.min(item.level, 3) * 16 }}
            >
              <Text
                variant={on ? 'body-strong' : 'body'}
                tone={on ? 'primary' : 'default'}
                numberOfLines={2}
                className="min-w-0 flex-1"
              >
                {item.label}
              </Text>
              {item.page ? (
                <Text variant="caption" muted>
                  {item.page}
                </Text>
              ) : null}
            </Pressable>
          );
        }}
      />
    </Sheet>
  );
}

/** Zoom and fit, for the sheet that also has the page colour. */
export function PdfSizeControls({
  zoom,
  onZoom,
  onFit,
}: {
  zoom: { fit: PdfFit; zoom: number; percent: number } | null;
  onZoom: (factor: number) => void;
  onFit: (fit: PdfFit) => void;
}) {
  const { colors } = useTheme();
  const fitted = zoom?.zoom === 1 ? zoom.fit : null;
  return (
    <View className="gap-2">
      <Text variant="caption" style={{ fontWeight: '500' }}>
        Page size
      </Text>
      <View className="flex-row items-center gap-3">
        <Button label="Zoom out" size="sm" onPress={() => onZoom(0.8)} />
        <Text variant="body-strong" className="w-14 text-center">
          {zoom ? `${zoom.percent}%` : ''}
        </Text>
        <Button label="Zoom in" size="sm" onPress={() => onZoom(1.25)} />
      </View>
      <View className="flex-row gap-3" accessibilityRole="radiogroup">
        {(['width', 'page'] as const).map((f) => {
          const on = fitted === f;
          return (
            <Pressable
              key={f}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              onPress={() => onFit(f)}
              className="h-12 flex-1 items-center justify-center rounded-md"
              style={{
                borderWidth: on ? 2 : 1,
                borderColor: on ? colors.primary : colors.border,
              }}
            >
              <Text variant={on ? 'body-strong' : 'body'}>
                {f === 'width' ? 'Fit width' : 'Fit page'}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text variant="caption" muted>
        Pinch or tap twice to zoom. Tap the page to show or hide the menus.
      </Text>
    </View>
  );
}

export function DarkenPictures({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      onPress={() => onChange(!on)}
      className="min-h-14 flex-row items-center gap-4"
    >
      <View className="flex-1">
        <Text variant="body-strong">Darken pictures too</Text>
        <Text variant="caption" muted>
          For scanned pages. Photos look like negatives.
        </Text>
      </View>
      <SwitchVisual on={on} />
    </Pressable>
  );
}
