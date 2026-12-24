import type { BookDetail, Progress } from '@carrel/client';
import { View } from 'react-native';

import { BookRow } from '@/components/BookRow';
import { IconButton } from '@/components/Button';
import { authorLine, bytes, percent } from '@/lib/format';
import { onPhone } from '@/offline';
import { useOffline, usePlacesHere } from '@/offline/hooks';
import { useSession } from '@/session/SessionProvider';

import { confirmRemoval, copyLine } from './OnPhoneSheet';

/** Where they were last in any of its editions. */
const latest = (book: BookDetail) =>
  book.editions
    .flatMap((e): Progress[] => (e.progress ? [e.progress] : []))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];

/** The books on this phone, the last opened first. Without asking the server anything. */
export function PhoneBooks({ removable }: { removable?: boolean }) {
  const { session, phone } = useSession();
  const offline = useOffline();
  usePlacesHere();
  const items = offline
    .books()
    .map((b) => {
      const book = phone.withPlaces(b);
      return { book, place: latest(book) };
    })
    .sort(
      (a, b) =>
        Date.parse(b.place?.updatedAt ?? '1970') - Date.parse(a.place?.updatedAt ?? '1970') ||
        a.book.title.localeCompare(b.book.title),
    );
  return items.map(({ book, place }) => {
    const { ready, bytes: size, coming, done, total } = onPhone(offline, book);
    const caption = coming
      ? copyLine({ ready, bytes: size, coming: { ...coming, done, total } }, session?.ended)
      : [
          place ? `${percent(place.fraction)} · ${place.label}` : authorLine(book.authors),
          removable ? bytes(size) : null,
        ]
          .filter(Boolean)
          .join(' · ');
    return (
      <View key={book.id} className="flex-row items-center">
        <View className="min-w-0 flex-1">
          <BookRow book={book} caption={caption} />
        </View>
        {removable ? (
          <View className="pr-1">
            <IconButton
              icon="trash"
              size={20}
              label={`Remove “${book.title}” from this phone`}
              onPress={() =>
                confirmRemoval(book.title, () => {
                  for (const e of book.editions) offline.remove(e.id);
                })
              }
            />
          </View>
        ) : null}
      </View>
    );
  });
}
