import {
  CHANGED_SINCE,
  sharedElsewhere,
  sharingWords,
  type BookSummary,
  type Shelf,
} from '@carrel/client';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, FlatList, Pressable, View } from 'react-native';

import { useInvalidateLibrary } from '@/api/queries';
import { plural } from '@/lib/format';
import { createPresses } from '@/lib/pressed';
import { createShelving, type Shelving, type ShelvingOptions } from '@/lib/shelving';
import { useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { Button } from './Button';
import { CheckBox } from './CheckBox';
import { seenLines } from './SharingPreview';
import { Sheet } from './Sheet';
import { Text } from './Text';
import { useOnlyYours } from './useOnlyYours';

/** How many titles are named before "and 3 more". */
const NAMED = 5;

/**
 * Asks before books go on a shelf, and then puts them there. A shared shelf takes only shared books: of one's own
 * that aren't, nothing is shared unless it is ticked here.
 */
export function ShelveSheet({
  shelf,
  books,
  onClose,
  onBack,
  onDone,
  onGone,
}: {
  shelf: Shelf;
  /** Those to put on it, as they were chosen: none of them is there yet. */
  books: BookSummary[];
  onClose: () => void;
  /** To the choice of shelves, where there was one. */
  onBack?: () => void;
  onDone: () => void;
  onGone: (ids: string[]) => void;
}) {
  const { client, phone } = useSession();
  const snack = useSnackbar();
  const invalidate = useInvalidateLibrary();
  const options: ShelvingOptions = {
    client,
    change: phone.howSure.change,
    say: snack.show,
    onSettled: () => void invalidate(),
    onGone,
    onDone,
    onClose,
  };
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const [shelving] = useState(() => createShelving({ shelf, books }, () => latest.current));
  const now = useSyncExternalStore(shelving.subscribe, () => shelving.now);
  const close = () => !now.running && onClose();
  return now.review ? (
    <Review shelving={shelving} now={now} shelf={shelf} onClose={close} />
  ) : (
    <Ask shelving={shelving} now={now} shelf={shelf} onClose={close} onBack={onBack} />
  );
}

interface Page {
  shelving: Shelving;
  now: Shelving['now'];
  shelf: Shelf;
  onClose: () => void;
}

/** What was shared already, from here or not, and what isn't there any more. */
function SoFar({ now }: Pick<Page, 'now'>) {
  const { shared, elsewhere, lost, problem } = now;
  return (
    <>
      {shared.size ? <Text>{`You shared ${plural(shared.size, 'book')}.`}</Text> : null}
      {elsewhere.size ? <Text>{sharedElsewhere(elsewhere.size)}</Text> : null}
      {lost && !problem ? <Text>{lost}</Text> : null}
    </>
  );
}

function Ask({ shelving, now, shelf, onClose, onBack }: Page & { onBack?: () => void }) {
  const onlyYours = useOnlyYours();
  const { own, ready, running, problem, shared } = now;
  return (
    <Sheet
      visible
      onClose={onClose}
      title={`Add to ${shelf.name}?`}
      closeButton={false}
      scroll
      footer={
        <View className="flex-1 flex-row flex-wrap justify-end gap-2">
          {onBack && !shared.size ? (
            <Button size="sm" label="Other shelves" disabled={running} onPress={onBack} />
          ) : null}
          <Button size="sm" label="Close" disabled={running} onPress={onClose} />
          {own.length ? (
            <Button
              size="sm"
              label="Review what to share…"
              disabled={running}
              onPress={() => void shelving.review()}
            />
          ) : null}
          {ready.length ? (
            <Button
              size="sm"
              variant="primary"
              label={
                own.length
                  ? `Add the ${ready.length} shared`
                  : `Add ${plural(ready.length, 'book')}`
              }
              loading={running}
              onPress={() => void shelving.addReady()}
            />
          ) : null}
        </View>
      }
    >
      <View className="gap-3 px-6">
        {own.length ? (
          <>
            <Text>
              {/* (They were chosen earlier, and can be shared by now.) */}
              {own.length === 1 ? 'One of these books ' : `${own.length} of these books `}
              {own.every((b) => onlyYours(b.id))
                ? own.length === 1
                  ? 'is only yours'
                  : 'are only yours'
                : own.length === 1
                  ? 'wasn’t shared when last checked'
                  : 'weren’t shared when last checked'}
              , and a shared shelf takes only shared books. Nothing is shared unless you choose it.
            </Text>
            <View>
              {own.slice(0, NAMED).map((b) => (
                <Text key={b.id} muted numberOfLines={1}>
                  {b.title}
                </Text>
              ))}
              {own.length > NAMED ? <Text muted>{`and ${own.length - NAMED} more`}</Text> : null}
            </View>
          </>
        ) : ready.length ? (
          <Text>
            {`${plural(ready.length, 'book')} will go on it.${shelf.shared ? ' The shelf changes for everyone here.' : ''}`}
          </Text>
        ) : now.gone.size ? null : (
          <Text>They are all on this shelf already.</Text>
        )}
        <SoFar now={now} />
        {problem ? (
          <Text tone="danger" accessibilityRole="alert">
            {problem}
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}

/** One's own that aren't shared, each with what everyone would see of it, to tick. */
function Review({ shelving, now, shelf, onClose }: Page) {
  const { colors } = useTheme();
  const { own, ready, can, chosen, shown, looking, lookFailed, running, unticked, again } = now;
  const { problem } = now;
  const [pressed] = useState(createPresses);
  const all = chosen.length === can.length;
  const canIds = can.map((b) => b.id);
  const titleOf = (b: BookSummary) => shown?.get(b.id)?.title ?? b.title;
  const words = sharingWords(
    (chosen.length ? chosen : own).map((b) => ({ title: titleOf(b) })),
    true,
  );
  return (
    <Sheet
      visible
      onClose={onClose}
      title={own.length ? 'Share and add to the shelf?' : `Add to ${shelf.name}?`}
      closeButton={false}
      footer={
        <View className="flex-1 flex-row flex-wrap items-center justify-end gap-2">
          {/* (Here, where it's in sight however far down the list one is.) */}
          {unticked ? (
            <Text variant="caption" className="w-full" accessibilityRole="alert">
              Some of those you ticked have changed since, so they’re not ticked any more. Look
              again.
            </Text>
          ) : null}
          {problem && !(unticked && problem === CHANGED_SINCE) ? (
            <Text
              variant="caption"
              tone={problem === CHANGED_SINCE ? undefined : 'danger'}
              className="w-full"
              accessibilityRole="alert"
            >
              {problem}
            </Text>
          ) : null}
          <Button size="sm" label="Back" disabled={running} onPress={() => shelving.back()} />
          <Button
            size="sm"
            variant="primary"
            label={
              chosen.length
                ? `Share ${chosen.length} and add ${ready.length + chosen.length}`
                : again
                  ? 'Try the shelf again'
                  : own.length
                    ? 'Share and add'
                    : `Add ${plural(ready.length, 'book')}`
            }
            loading={running}
            disabled={!again && (own.length ? !chosen.length || looking : !ready.length)}
            onPress={() => void (chosen.length ? shelving.shareAndAdd() : shelving.addReady())}
          />
        </View>
      }
    >
      {(heading) => (
        <FlatList
          data={shown ? own : []}
          keyExtractor={(b) => b.id}
          extraData={now}
          style={{ flexGrow: 0, flexShrink: 1 }}
          ListHeaderComponent={
            <>
              {heading}
              <View className="gap-3 px-6 pb-2">
                <SoFar now={now} />
                {own.length ? words.text.map((t) => <Text key={t}>{t}</Text>) : null}
                {!own.length ? null : shown ? (
                  <>
                    <Text>Under each book is what everyone will see.</Text>
                    {can.length ? (
                      <Button
                        size="sm"
                        label={all ? 'Untick all' : `Tick all ${can.length}`}
                        disabled={running || looking}
                        {...pressed('all', () =>
                          all ? shelving.untick(canIds) : shelving.tick(canIds, shown),
                        )}
                      />
                    ) : null}
                  </>
                ) : lookFailed ? (
                  <>
                    <Text tone="danger" accessibilityRole="alert">
                      {lookFailed}
                    </Text>
                    <Button size="sm" label="Try again" onPress={() => void shelving.lookAgain()} />
                  </>
                ) : shown === null ? (
                  <Text>
                    Your server is from before it could say what everyone will see. Share the books
                    first, then add them to the shelf.
                  </Text>
                ) : (
                  <View className="flex-row items-center gap-3" accessibilityLiveRegion="polite">
                    <ActivityIndicator />
                    <Text muted>Checking what everyone will see…</Text>
                  </View>
                )}
              </View>
            </>
          }
          renderItem={({ item: b }) => {
            const seen = shown?.get(b.id);
            const on = chosen.includes(b);
            const off = running || looking || !seen || !!seen.cannot;
            const lines = seen
              ? seenLines(seen).map((line) => (seen.cannot ? `Can’t be shared. ${line}` : line))
              : ['This book isn’t in your library any more.'];
            return (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on, disabled: off }}
                accessibilityLabel={[titleOf(b), ...lines].join(', ')}
                disabled={off}
                {...pressed(b.id, () =>
                  on ? shelving.untick([b.id]) : shelving.tick([b.id], shown),
                )}
                android_ripple={{ color: colors['surface-2'] }}
                className="min-h-12 flex-row gap-4 px-6 py-2"
              >
                <View style={{ opacity: seen && !seen.cannot ? 1 : 0.45 }}>
                  <CheckBox on={on} />
                </View>
                <View className="min-w-0 flex-1">
                  <Text>{titleOf(b)}</Text>
                  {lines.map((line, i) => (
                    <Text key={i} variant="caption" muted>
                      {line}
                    </Text>
                  ))}
                </View>
              </Pressable>
            );
          }}
        />
      )}
    </Sheet>
  );
}
