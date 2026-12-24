import {
  ApiError,
  askWhoWillSee,
  changedSince,
  changeWhoSees,
  EDITION_SHARING,
  editionSharingDone,
  effectWords,
  isLastShared,
  LAST_SHARED,
  nobodyElseSees,
  STAYS_WITH_THEM,
  type BookSummary,
  type EditionSharing,
  type OneShared,
  type PreviewResponse,
} from '@carrel/client';
import { useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useInvalidateLibrary } from '@/api/queries';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { Sheet } from './Sheet';
import { Text } from './Text';

interface Asked {
  one: OneShared;
  what: 'share' | 'show';
  /** What the server says it would do. `null`: it's from before it could say. Not there while it's asked. */
  answer?: PreviewResponse | null;
  busy?: boolean;
  problem?: string;
}

const message = (e: unknown) =>
  e instanceof ApiError
    ? e.message
    : 'Your server didn’t answer. Check the connection, then try again.';

/** For a server that can't say what others will see. True of every file, on a book that is shared or not. */
const ownWords = {
  title: undefined,
  yes: undefined,
  paragraphs: [
    'Everyone who sees the book will see this file too, and can read, listen to and download it.',
    `You can stop at any time. ${STAYS_WITH_THEM}`,
  ],
};

/**
 * Changes who sees one file of a book, or one summary or notes about it. Before others get to see something, the
 * server says what that is and the person agrees; what is done carries that answer's mark, so nothing is shared that
 * they weren't told of. `sheet` belongs at the end of the screen.
 */
export function useWhoSees({
  book,
  onLastShared,
}: {
  book: Pick<BookSummary, 'sharedBy'> | undefined;
  /** It is the only file others can open in the book, and `note` says what can be done instead. */
  onLastShared?: (note: string) => void;
}): { change: (one: OneShared, what: EditionSharing) => void; sheet: ReactNode } {
  const { client } = useSession();
  const invalidate = useInvalidateLibrary();
  const snack = useSnackbar();
  const [asked, setAsked] = useState<Asked | null>(null);
  /** Counts what was asked: an answer to a question that was closed, or asked again, is for nobody. */
  const turn = useRef(0);

  const close = () => {
    turn.current += 1;
    setAsked(null);
  };

  const send = async (one: OneShared, what: EditionSharing, answer?: PreviewResponse | null) => {
    const now = await changeWhoSees(client, one, what, answer?.mark);
    const effects = answer?.effects;
    close();
    // (As it is now: the book's owner may have hidden it since it was looked at.)
    snack.show(
      editionSharingDone(
        what,
        now.hiddenByOwner ? (book?.sharedBy?.name ?? 'the book’s owner') : undefined,
        effects?.operation === 'setEditionHidden' ? effects.seenBy : undefined,
      ),
    );
  };

  /** Whether that was said. Otherwise the caller says it. */
  const refused = (e: unknown) => {
    if (!onLastShared || !isLastShared(e)) return false;
    close();
    onLastShared(LAST_SHARED);
    return true;
  };

  const look = async (one: OneShared, what: 'share' | 'show', problem?: string) => {
    const mine = ++turn.current;
    const first: Asked = { one, what, ...(problem ? { problem } : {}) };
    setAsked(first);
    try {
      const answer = await askWhoWillSee(client, one, what);
      if (mine !== turn.current) return;
      if (!answer || !nobodyElseSees(answer)) return setAsked({ ...first, answer });
      // Nobody else gets to see it by this. (The mark goes along all the same: the book may be shared by now.)
      await agree({ ...first, answer });
    } catch (e) {
      if (mine === turn.current) setAsked({ ...first, problem: message(e) });
    }
  };

  const agree = async (q: Asked) => {
    const mine = turn.current;
    setAsked({ ...q, busy: true });
    try {
      await send(q.one, q.what, q.answer);
    } catch (e) {
      if (mine !== turn.current || refused(e)) return;
      // It's something else by now: asked again, as things are.
      if (changedSince(e))
        return void look(q.one, q.what, 'It changed while you were looking. Look again.');
      setAsked({ ...q, problem: message(e) });
    } finally {
      void invalidate();
    }
  };

  const change = (one: OneShared, what: EditionSharing) => {
    if (what === 'share' || what === 'show') return void look(one, what);
    void send(one, what)
      .catch((e: unknown) => {
        if (!refused(e)) snack.show(message(e));
      })
      .finally(() => void invalidate());
  };

  const label = asked && EDITION_SHARING[asked.what].label;
  const words =
    !asked || asked.answer === undefined
      ? undefined
      : asked.answer
        ? effectWords(asked.answer.effects)
        : ownWords;
  const waiting = !!asked && !words && !asked.problem;
  const sheet = (
    <Sheet
      visible={!!asked}
      onClose={() => {
        if (!asked?.busy) close();
      }}
      closeButton={false}
      title={words?.title ?? `${label}?`}
      footer={
        <View className="flex-1 flex-row flex-wrap justify-end gap-3">
          <Button label="Cancel" disabled={!!asked?.busy} onPress={close} />
          {words || waiting ? (
            <Button
              label={words?.yes ?? label ?? ''}
              variant="primary"
              disabled={!words}
              loading={!!asked?.busy}
              onPress={() => asked && void agree(asked)}
            />
          ) : (
            <Button
              label="Try again"
              variant="primary"
              onPress={() => asked && void look(asked.one, asked.what)}
            />
          )}
        </View>
      }
    >
      <View className="gap-3 px-6">
        {asked?.problem ? (
          <Text tone="danger" accessibilityRole="alert">
            {asked.problem}
          </Text>
        ) : null}
        {words?.paragraphs.map((p) => (
          <Text key={p}>{p}</Text>
        ))}
        {waiting ? (
          <View className="flex-row items-center gap-3" accessibilityLiveRegion="polite">
            <ActivityIndicator />
            <Text muted>Checking who will see it…</Text>
          </View>
        ) : null}
      </View>
    </Sheet>
  );
  return { change, sheet };
}
