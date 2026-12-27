import type { ReactNode } from 'react';
import { View } from 'react-native';

import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { Sheet } from './Sheet';

export const cantSave = (kind: 'bookmark' | 'highlight') =>
  `Can’t save the ${kind}: this phone is full. Free up some space.`;

/** Runs a change of a bookmark or a highlight. Returns whether the phone could keep it, and says so if not. */
export function useKeep(kind: 'bookmark' | 'highlight') {
  const snack = useSnackbar();
  return (change: () => void): boolean => {
    try {
      change();
      return true;
    } catch {
      snack.show(cantSave(kind));
      return false;
    }
  };
}

/** A bookmark or a highlight, to change or delete. */
export function MarkSheet({
  onDelete,
  onSave,
  ...sheet
}: {
  visible: boolean;
  title: string;
  /** Where it is. */
  note: string;
  onClose: () => void;
  onSave: () => void;
  /** Not given for one that isn't saved yet. */
  onDelete?: () => void;
  children: ReactNode;
}) {
  return (
    <Sheet
      {...sheet}
      closeButton={false}
      scroll
      footer={
        // (With large text they need two lines.)
        <View className="flex-1 flex-row flex-wrap items-center justify-end gap-3">
          {onDelete ? (
            <View className="mr-auto">
              <Button variant="danger" icon="trash" label="Delete" onPress={onDelete} />
            </View>
          ) : null}
          <Button label="Cancel" onPress={sheet.onClose} />
          <Button label="Save" variant="primary" onPress={onSave} />
        </View>
      }
    />
  );
}
