import { shortTitle } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { useQueryKey } from '@/api/queries';
import { Icon } from '@/components/Icon';
import { Sheet } from '@/components/Sheet';
import { SwitchVisual } from '@/components/Switch';
import { Text } from '@/components/Text';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

export interface Scope {
  book?: { id: string; title: string };
  protect?: boolean;
  onProtect: (on: boolean) => void;
}

/** "Moby-Dick · no spoilers", with what that means and the switch for this book. */
export function ScopeLine({ book, protect, onProtect, name }: Scope & { name: string }) {
  const [open, setOpen] = useState(false);
  const { client } = useSession();
  const { colors } = useTheme();
  const qc = useQueryClient();
  const key = useQueryKey();
  const snack = useSnackbar();
  if (!book)
    return (
      <Text variant="caption" muted>
        Your library
      </Text>
    );
  const on = protect !== false;
  const change = async () => {
    onProtect(!on);
    try {
      const saved = await client.updateBook(book.id, { spoilerProtection: !on });
      qc.setQueryData([key, 'book', book.id], saved);
    } catch (e) {
      onProtect(on);
      setOpen(false);
      snack.show(e instanceof Error ? e.message : 'Couldn’t change that. Try again.');
    }
  };
  return (
    <>
      <Pressable
        accessibilityRole="button"
        onPress={() => setOpen(true)}
        hitSlop={{ top: 24, bottom: 12 }}
        className="flex-row items-center gap-1"
      >
        <Text variant="caption" muted numberOfLines={1} className="flex-shrink">
          {shortTitle(book.title)}
        </Text>
        <Text variant="caption" muted>
          {on ? '· no spoilers' : '· spoilers on'}
        </Text>
        <Icon name="info" size={14} color={colors['text-muted']} />
      </Pressable>
      <Sheet visible={open} onClose={() => setOpen(false)} title="No spoilers">
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel={`No spoilers for ${book.title}`}
          accessibilityState={{ checked: on }}
          onPress={() => void change()}
          className="flex-row items-start gap-4 px-6"
        >
          <Text muted className="flex-1">
            {name} reads only as far as you’ve got in this book, in the ebook or the audiobook. It
            asks before it looks further.
          </Text>
          <View>
            <SwitchVisual on={on} />
          </View>
        </Pressable>
      </Sheet>
    </>
  );
}
