import {
  HIGHLIGHT_COLORS,
  highlightsToDraw,
  newHighlight,
  TEXT_NOT_FOUND,
  type Highlight,
  type HighlightColor,
  type HighlightDraft,
  type SelectedText,
} from '@carrel/client';
import { highlightColors, type Palette } from '@carrel/ui-tokens';
import { uuid } from 'expo';
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { FlatList, Pressable, useWindowDimensions, View } from 'react-native';

import { percent } from '@/lib/format';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { IconButton } from './Button';
import { Icon } from './Icon';
import { cantSave, MarkSheet, useKeep } from './MarkSheet';
import { Text } from './Text';
import { TextField } from './TextField';

/** The server's API level that keeps highlights. */
const HIGHLIGHTS_SINCE = 36;

const whereOf = (h: HighlightDraft) =>
  h.moved === 'not_found'
    ? TEXT_NOT_FOUND
    : [h.label, percent(h.fraction)].filter(Boolean).join(' · ');

/** This person's highlights in the ebook that is open, in its order. */
export function useHighlights(editionId: string) {
  const { client, phone } = useSession();
  const { highlights } = phone;
  const keep = useKeep('highlight');
  const all = useSyncExternalStore(highlights.subscribe, () => highlights.all);
  const list = useMemo(() => all.filter((h) => h.editionId === editionId), [all, editionId]);
  /** Those that came from an ebook that was deleted. The reader looks for them. */
  const moved = useMemo(() => list.filter((h) => h.moved === 'unchecked'), [list]);
  // (It doesn't look at the version.)
  const drawn = useMemo(() => highlightsToDraw(list as Highlight[]), [list]);
  const level = client.serverLevel();
  const make = (selected: SelectedText, color: HighlightColor) =>
    newHighlight(editionId, selected, color, uuid.v4(), phone.clock.now().at);
  return {
    list,
    moved,
    /** For the reader. */
    drawn,
    /** A server from before highlights doesn't take them. */
    canAdd: level === undefined || level >= HIGHLIGHTS_SINCE,
    /** Whether it was kept. */
    add: (selected: SelectedText, color: HighlightColor) =>
      keep(() => highlights.save(make(selected, color), { color, note: null })),
    /** For the sheet. Nothing is kept until they save it. */
    draft: (selected: SelectedText) => make(selected, 'yellow'),
  };
}

function Colors({
  value,
  onPick,
}: {
  /** The one it has now. None in the bar, where a colour does something right away. */
  value?: HighlightColor;
  onPick: (color: HighlightColor) => void;
}) {
  return (
    <View className="flex-row" accessibilityRole={value && 'radiogroup'}>
      {HIGHLIGHT_COLORS.map(({ color, name }) => (
        <Pressable
          key={color}
          accessibilityRole={value ? 'radio' : 'button'}
          accessibilityLabel={value ? name : `Highlight: ${name}`}
          accessibilityState={value ? { checked: value === color } : undefined}
          onPress={() => onPick(color)}
          className="h-12 w-11 items-center justify-center"
        >
          <View
            className={`h-9 w-9 items-center justify-center rounded-full border-2 ${value === color ? 'border-primary' : 'border-transparent'}`}
          >
            <View
              style={{
                width: 26,
                height: 26,
                borderRadius: 13,
                backgroundColor: highlightColors[color].dot,
                borderWidth: 1,
                borderColor: 'rgba(0,0,0,0.16)',
              }}
            />
          </View>
        </Pressable>
      ))}
    </View>
  );
}

/** The text that is highlighted, beside its colour. */
function Quote({
  color,
  text,
  children,
}: {
  color: HighlightDraft['color'];
  text: HighlightDraft['text'];
  children?: ReactNode;
}) {
  return (
    <View className="min-w-0 flex-1 flex-row gap-3">
      <View
        className="my-1 w-1 rounded-sm"
        style={{ backgroundColor: highlightColors[color ?? 'yellow'].dot }}
      />
      <View className="min-w-0 flex-1 gap-1">
        <Text variant="reader" numberOfLines={3} style={{ fontSize: 16, lineHeight: 23 }}>
          {text}
        </Text>
        {children}
      </View>
    </View>
  );
}

/** Beside the chapters: a tap goes there, ⋯ opens it. */
export function HighlightList({
  list,
  onPick,
  onEdit,
}: {
  list: readonly HighlightDraft[];
  onPick: (highlight: HighlightDraft) => void;
  onEdit: (highlight: HighlightDraft) => void;
}) {
  const { height } = useWindowDimensions();
  return (
    <FlatList
      style={{ maxHeight: height * 0.5 }}
      data={list}
      keyExtractor={(h) => h.id}
      ListEmptyComponent={
        <Text muted className="px-6 py-2">
          No highlights.
        </Text>
      }
      renderItem={({ item: h }) => (
        <View className="flex-row items-start pr-3">
          <Pressable
            accessibilityRole="button"
            onPress={() => onPick(h)}
            className="min-w-0 flex-1 flex-row py-2 pl-6"
          >
            <Quote color={h.color} text={h.text}>
              {h.note ? (
                <Text variant="caption" style={{ fontWeight: '500' }}>
                  {h.note}
                </Text>
              ) : null}
              <Text variant="caption" muted numberOfLines={1}>
                {whereOf(h)}
              </Text>
            </Quote>
          </Pressable>
          <IconButton
            icon="more"
            label={`Edit highlight: ${(h.text ?? '').slice(0, 60)}`}
            onPress={() => onEdit(h)}
          />
        </View>
      )}
    />
  );
}

/** The note and the colour of a highlight, and deleting it. */
export function HighlightSheet({
  visible,
  highlight,
  onClose,
}: {
  visible: boolean;
  /** As it was when they opened it, or a new one. */
  highlight: HighlightDraft | null;
  onClose: () => void;
}) {
  const { highlights } = useSession().phone;
  const snack = useSnackbar();
  const keep = useKeep('highlight');
  const [color, setColor] = useState<HighlightColor>('yellow');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!visible) return;
    setError('');
    setColor(highlight?.color ?? 'yellow');
    setNote(highlight?.note ?? '');
  }, [visible, highlight]);
  if (!highlight) return null;
  const look = { color: highlight.color ?? 'yellow', note: highlight.note ?? null };
  const isNew = !highlights.all.some((h) => h.id === highlight.id);
  const save = () => {
    const next = { color, note: note.trim() || null };
    try {
      if (isNew || next.color !== look.color || next.note !== look.note)
        highlights.save(highlight, next);
      onClose();
    } catch {
      // (It stays open, with what they typed.)
      setError(cantSave('highlight'));
    }
  };
  const remove = () => {
    onClose();
    if (!keep(() => highlights.remove(highlight.id))) return;
    // (Under another ID: the server remembers that this one was deleted.)
    const again = { ...highlight, id: uuid.v4(), version: null };
    snack.show('Highlight deleted.', {
      action: 'Undo',
      onAction: () => keep(() => highlights.save(again, look)),
    });
  };
  return (
    <MarkSheet
      visible={visible}
      title="Highlight"
      note={whereOf(highlight)}
      onClose={onClose}
      onSave={save}
      onDelete={isNew ? undefined : remove}
    >
      <View className="gap-2 px-6">
        <View className="flex-row">
          <Quote color={color} text={highlight.text} />
        </View>
        <View className="-ml-1">
          <Colors value={color} onPick={setColor} />
        </View>
        <TextField
          label="Note"
          value={note}
          onChangeText={setNote}
          maxLength={20_000}
          multiline
          autoFocus={isNew}
          error={error}
          style={{ minHeight: 72, maxHeight: 168, paddingVertical: 12, textAlignVertical: 'top' }}
        />
      </View>
    </MarkSheet>
  );
}

/** What can be done with the text that is selected. */
export function SelectionBar({
  pal,
  onColor,
  onNote,
  onListen,
}: {
  pal: Palette;
  /** Not where there can't be highlights. */
  onColor?: (color: HighlightColor) => void;
  onNote: () => void;
  /** Only with an audiobook to read along with. */
  onListen?: () => void;
}) {
  return (
    <View
      accessibilityRole="toolbar"
      accessibilityLabel="Selected text"
      className="flex-row flex-wrap items-center justify-center px-2 py-1"
      style={{
        borderRadius: 28,
        backgroundColor: pal.surface,
        borderWidth: 1,
        borderColor: pal.border,
        boxShadow: '0 6px 22px rgba(0,0,0,0.22)',
      }}
    >
      {onColor ? (
        <>
          <Colors onPick={onColor} />
          <View className="mx-1 h-7 w-px" style={{ backgroundColor: pal.border }} />
          <Pressable
            accessibilityRole="button"
            onPress={onNote}
            className="h-12 flex-row items-center gap-2 px-3"
          >
            <Icon name="note" size={20} color={pal.text} />
            <Text variant="caption" tone="none" style={{ color: pal.text, fontWeight: '500' }}>
              Note
            </Text>
          </Pressable>
        </>
      ) : null}
      {onListen ? (
        <IconButton
          icon="headphones"
          label="Listen from here"
          size={22}
          color={pal.text}
          onPress={onListen}
        />
      ) : null}
    </View>
  );
}
