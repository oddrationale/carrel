import { PRIVACY_URL, TERMS_URL } from '@carrel/client';
import * as Linking from 'expo-linking';

import { Text } from './Text';

/** Under the button of the sign-in screen. */
export function AcceptTerms() {
  const link = (url: string, words: string) => (
    <Text
      variant="caption"
      tone="primary"
      accessibilityRole="link"
      style={{ textDecorationLine: 'underline' }}
      onPress={() => void Linking.openURL(url).catch(() => {})}
    >
      {words}
    </Text>
  );
  return (
    <Text variant="caption" muted className="text-center">
      By signing in, you accept the {link(TERMS_URL, 'terms')} and{' '}
      {link(PRIVACY_URL, 'privacy policy')}.
    </Text>
  );
}
