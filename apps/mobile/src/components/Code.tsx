import { useState } from 'react';
import { Clipboard, Share, View } from 'react-native';

import { IconButton } from './Button';
import { Text } from './Text';

/**
 * An address, code or token, with Copy and Share (it is often for another device). The clipboard is
 * React Native's own: marked for removal, but already in the app, so this needs no new APK.
 */
export function Code({ label, children }: { label: string; children: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    Clipboard.setString(children);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <View className="flex-row items-center rounded-md bg-surface-2 py-1 pl-4 pr-1">
      <Text
        variant="caption"
        selectable
        className="flex-1 py-2"
        style={{ fontFamily: 'monospace' }}
      >
        {children}
      </Text>
      <IconButton
        icon="share"
        label={`Share ${label}`}
        onPress={() => void Share.share({ message: children }).catch(() => {})}
      />
      <IconButton
        icon={copied ? 'check' : 'copy'}
        label={copied ? 'Copied' : `Copy ${label}`}
        onPress={copy}
      />
    </View>
  );
}
