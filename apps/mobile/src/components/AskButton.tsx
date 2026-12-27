import { router } from 'expo-router';

import { useOwnAgent } from '@/api/queries';

import { IconButton } from './Button';

/** Opens Ask Carrel: the chat that was open last or, from a book, a new one about it. Only there when it's on. */
export function AskButton({ about }: { about?: string }) {
  if (!useOwnAgent().data?.on) return null;
  return (
    <IconButton
      icon="sparkles"
      label={about ? 'Ask about this book' : 'Ask Carrel'}
      onPress={() => router.push({ pathname: '/ask', params: about ? { about } : {} })}
    />
  );
}
