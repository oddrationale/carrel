import { ApiError, effectWords, NOT_DELETED, type PreviewResponse } from '@carrel/client';
import { Alert } from 'react-native';

import { useInvalidateLibrary } from '@/api/queries';
import { usePlayerState } from '@/audio';
import { stopPlayback, useNowPlaying } from '@/audio/nowPlaying';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

export const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong. Try again.';

/** A yes or no about one file */
export const askAbout = (
  title: string,
  text: string,
  yes: string,
  danger: boolean,
  onPress: () => void,
) =>
  Alert.alert(title, text, [
    { text: 'Cancel', style: 'cancel' },
    { text: yes, ...(danger ? { style: 'destructive' as const } : {}), onPress },
  ]);

/**
 * Deletes a file, or only the older audio of one, once the person agrees. What goes with it, the notes made for it
 * included, and who loses them, is the server's to say, and what is done carries that answer's mark.
 */
export function useRemoveFile() {
  const { client } = useSession();
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const np = useNowPlaying();
  const st = usePlayerState();
  return async (
    id: string,
    {
      title,
      done,
      older = false,
      more,
      ownWords,
    }: {
      title: string;
      done: string;
      /** Only the audio that newer audio replaced goes. */
      older?: boolean;
      /** Looked up after the server's answer, and said under it */
      more?: () => Promise<string[]>;
      /** For a server from before it could say */
      ownWords?: string;
    },
  ) => {
    let asked: PreviewResponse | undefined;
    let text: string[];
    try {
      asked = await client.previewChange({
        operation: older ? 'deleteReplacedAudio' : 'deleteEdition',
        input: { id },
      });
      text = [...effectWords(asked.effects).paragraphs, ...((await more?.()) ?? [])];
    } catch (e) {
      if (!ownWords || !(e instanceof ApiError && e.code === 'server_too_old')) {
        void invalidate();
        return snack.show(message(e));
      }
      text = [ownWords];
    }
    askAbout(title, text.join('\n\n'), 'Delete', true, () => {
      void (older ? client.removeReplacedAudio : client.removeEdition)(id, asked?.mark)
        .then(async () => {
          if (!older && np.book?.editionId === id && !st.idle) await stopPlayback();
          snack.show(done);
        })
        .catch((e: unknown) =>
          snack.show(e instanceof ApiError && e.code === 'changed' ? NOT_DELETED : message(e)),
        )
        .finally(invalidate);
    });
  };
}
