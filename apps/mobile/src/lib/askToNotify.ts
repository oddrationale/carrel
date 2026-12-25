import { Alert, PermissionsAndroid } from 'react-native';

import { KEYS, storage } from './storage';

const PERMISSION = 'android.permission.POST_NOTIFICATIONS';

/** With the first download, and never again. It has begun by then, and goes on whatever they say. */
export async function askToNotify() {
  try {
    if (await storage.get(KEYS.askedToNotify)) return;
    if (await PermissionsAndroid.check(PERMISSION)) return;
    await storage.set(KEYS.askedToNotify, '1');
  } catch {
    // It can't be remembered. Better not to ask than to ask each time.
    return;
  }
  Alert.alert(
    'Show downloads as a notification?',
    'It says how far a download is while Carrel is closed, and lets you cancel it. Without it they go on just the same.',
    [
      { text: 'Not now', style: 'cancel' },
      {
        text: 'Continue',
        onPress: () => void PermissionsAndroid.request(PERMISSION).catch(() => {}),
      },
    ],
  );
}
