import {
  followReading,
  isFromReader,
  readerLink,
  type Locator,
  type Moment,
  type Progress,
} from '@carrel/client';
import { dark, light, type Palette } from '@carrel/ui-tokens';
import { useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Pressable,
  ScrollView,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { AndroidWebViewProps } from 'react-native-webview/lib/WebViewTypes';

// The package's merged iOS/Android/Windows prop types collapse to `never` under TS 6; Android is all we ship.
const AndroidWebView = WebView as unknown as React.ComponentType<
  AndroidWebViewProps & { ref?: React.Ref<WebView> }
>;

import { usePlayerState } from '@/audio';
import { setRate } from '@/audio/nowPlaying';
import {
  lookUpPlace,
  useBook,
  useProgress,
  useQueryKey,
  useSearch,
  useServerStatus,
} from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
import { Icon } from '@/components/Icon';
import {
  DarkenPictures,
  PdfContentsSheet,
  PdfSizeControls,
  type PdfFit,
  type PdfTocItem,
} from '@/components/PdfSheets';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { Snippet } from '@/components/Snippet';
import { FONT_FAMILY, Text } from '@/components/Text';
import { percent } from '@/lib/format';
import { places } from '@/lib/places';
import { placeAfter, readerPlaceState } from '@/lib/reader-place';
import { KEYS, storage } from '@/lib/storage';
import { offline, placeFile } from '@/offline';
import {
  answerReader,
  loadPhoneReader,
  PHONE_READER,
  type PhoneReader,
} from '@/offline/reader-page';
import { ReadAlongBar } from '@/readalong/ReadAlongBar';
import { useReadAlong, type ReaderPlace } from '@/readalong/useReadAlong';
import { deviceName, useSession } from '@/session/SessionProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { useSnackbar } from '@/ui/Snackbar';

type ReaderTheme = 'light' | 'sepia' | 'dark';
/** One long column, or a page at a time. */
type ReaderFlow = 'scrolled' | 'paginated';
/** The version of the reader page's messages this app knows (packages/reader/src/standalone.ts). */
const READER_MESSAGES = 1;
const SIZES = [14, 16, 18, 20, 22, 24, 28];
const SPEEDS = [0.8, 1, 1.2, 1.5, 2];

/** Servers from this level on have a reader for PDFs. */
const PDF_API_LEVEL = 13;

interface Relocate {
  locator: Locator & { cfi?: string; href?: string };
  fraction: number;
  chapterLabel: string;
  chapterTitle: string;
  /** Unknown in a book with a fixed layout. */
  minutesLeftInChapter?: number | null;
  /** In a PDF. */
  page?: number;
  pageCount?: number;
  /** In a PDF: they scrolled or went somewhere. Opening the book or zooming isn't reading. */
  moved?: boolean;
}

function paletteFor(t: ReaderTheme): Palette {
  if (t === 'dark') return dark;
  if (t === 'sepia')
    return {
      ...light,
      bg: light['sepia-paper'],
      surface: light['sepia-paper'],
      text: light['sepia-ink'],
    };
  return light;
}

/** Reader prefs live on the phone (theme follows the app until the user picks one). */
function useReaderPrefs() {
  const { scheme } = useTheme();
  const [theme, setThemeState] = useState<ReaderTheme | null>(null);
  const [size, setSizeState] = useState<number | null>(null);
  const [flow, setFlowState] = useState<ReaderFlow>('scrolled');
  const [pdfFit, setPdfFitState] = useState<PdfFit | null>(null);
  const [darkenPictures, setDarkenState] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void Promise.all([
      storage.get(KEYS.readerTheme),
      storage.get(KEYS.readerFontSize),
      storage.get(KEYS.readerFlow),
      storage.get(KEYS.readerPdfFit),
      storage.get(KEYS.readerPdfPictures),
    ])
      .then(([t, s, f, fit, pictures]) => {
        if (t === 'light' || t === 'sepia' || t === 'dark') setThemeState(t);
        if (s && SIZES.includes(Number(s))) setSizeState(Number(s));
        if (f === 'paginated') setFlowState(f);
        if (fit === 'page' || fit === 'width') setPdfFitState(fit);
        if (pictures === 'invert') setDarkenState(true);
      })
      .finally(() => setLoaded(true));
  }, []);
  return {
    loaded,
    theme: theme ?? (scheme === 'dark' ? 'dark' : 'light'),
    size: size ?? 18,
    flow,
    pdfFit,
    darkenPictures,
    setTheme: (t: ReaderTheme) => {
      setThemeState(t);
      storage.set(KEYS.readerTheme, t).catch(() => {});
    },
    setSize: (n: number) => {
      setSizeState(n);
      storage.set(KEYS.readerFontSize, String(n)).catch(() => {});
    },
    setFlow: (f: ReaderFlow) => {
      setFlowState(f);
      storage.set(KEYS.readerFlow, f).catch(() => {});
    },
    setPdfFit: (f: PdfFit) => {
      setPdfFitState(f);
      storage.set(KEYS.readerPdfFit, f).catch(() => {});
    },
    setDarkenPictures: (on: boolean) => {
      setDarkenState(on);
      storage.set(KEYS.readerPdfPictures, on ? 'invert' : 'keep').catch(() => {});
    },
  };
}

/** Laid over the page, full width. */
const OVER = { position: 'absolute', left: 0, right: 0, zIndex: 1 } as const;

export default function ReaderScreen() {
  const params = useLocalSearchParams<{
    editionId: string;
    bookId?: string;
    start?: string;
    href?: string;
    q?: string;
    /** Start reading along on open: from the reading place, or following the audio (player → Read along). */
    readAlong?: 'reading' | 'audio';
  }>();
  const { editionId } = params;
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { colors } = useTheme();
  const { session, client } = useSession();
  const snack = useSnackbar();
  const qc = useQueryClient();
  const key = useQueryKey();
  const book = useBook(params.bookId ?? offline.bookOfEdition(editionId)?.id);
  const edition = book.data?.editions.find((e) => e.id === editionId);
  const pdf = edition?.format === 'pdf';
  /** The copy on this phone, if there is one now. It stays until the book is closed. */
  const [local] = useState(() => offline.copy(editionId)?.files[0]);
  useEffect(() => (local ? offline.hold(editionId) : undefined), [local, editionId]);
  const [phoneReader, setPhoneReader] = useState<PhoneReader | null>(null);
  const status = useServerStatus();
  const serverTooOld =
    !local && pdf && !!status.data && (status.data.apiLevel ?? 1) < PDF_API_LEVEL;
  const hasHit = !!(params.href && params.q);
  const linkedPlace = !!(params.start || params.href);
  // Latch the first URL. Later refetches must not reload the page or stop a book that is open.
  const [uri, setUri] = useState<string | null>(null);
  const progress = useProgress(linkedPlace || local || uri ? undefined : editionId);
  const prefs = useReaderPrefs();
  const web = useRef<WebView>(null);

  const [chrome, setChrome] = useState(true);
  const [toc, setToc] = useState<PdfTocItem[] | null>(null);
  const [zoom, setZoom] = useState<{ fit: PdfFit; zoom: number; percent: number } | null>(null);
  const [loc, setLoc] = useState<Relocate | null>(null);
  const [ready, setReady] = useState(false);
  /** The book has pages of its own (a picture book, a comic): settings for text don't apply. */
  const [fixed, setFixed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What can be done about the error. */
  const [remedy, setRemedy] = useState<null | 'download' | 'again'>(null);
  const [sheet, setSheet] = useState<null | 'chapters' | 'text' | 'search' | 'speed'>(null);
  const [searchText, setSearchText] = useState(params.q ? '' : '');
  const [searchQ, setSearchQ] = useState('');
  const search = useSearch(searchQ, params.bookId, 50);

  /** Where they moved to, and when, until it is saved. */
  const pending = useRef<{ place: Relocate; at: Moment } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Only for a server from before API level 14, whose reader doesn't say whether they moved. */
  const quietUntil = useRef(Number.POSITIVE_INFINITY);
  /** Opened at a search hit or citation: the reading place stays put until they read on from there. */
  const [isReading] = useState(() => followReading(linkedPlace));
  const savedOnce = useRef(false);
  /** Where the reader is, by its last message. */
  const newest = useRef<Relocate['locator'] | null>(null);
  /** Opening the page again, where it was. */
  const resume = useRef<Relocate['locator'] | null>(null);
  /** Where this phone was last. A book on the phone opens there, without waiting for the server. */
  const [lastHere] = useState(() =>
    local && !linkedPlace && session ? placeFile.last(session.user.id, editionId) : null,
  );
  const onScreen = useRef(true);
  /** The places that were on this screen, or were offered. */
  const known = useRef<number[]>([lastHere?.fraction ?? 0]);

  const pal = paletteFor(prefs.theme);
  /** Text selected in a book with a synced audiobook: "Listen from here" is offered. */
  const [selection, setSelection] = useState<ReaderPlace | null>(null);
  // Hiding the status bar can take its inset away; the page mustn't move when it does.
  const [topInset, setTopInset] = useState(insets.top);
  if (insets.top > topInset) setTopInset(insets.top);

  // Build the URL once (theme and size changes go over the bridge so the page doesn't reload).
  // Wait for a fresh fetch: cached progress from an earlier visit may be behind what was saved since.
  const placeState = readerPlaceState(!!uri, linkedPlace || !!local || !!resume.current, progress);
  const placeUnavailable = placeState === 'failed';
  const openingError = serverTooOld
    ? 'Your Carrel server needs an update before it can show PDFs.'
    : (error ?? (placeUnavailable ? 'Your saved place couldn’t be loaded.' : null));
  const file = edition?.files[0]?.id;
  // The page can't send this phone's sign-in, so it gets a link to this book alone.
  const [src, setSrc] = useState<string | null>(null);
  const [linkAttempt, setLinkAttempt] = useState(0);
  useEffect(() => {
    if (uri) return;
    let gone = false;
    if (local) {
      loadPhoneReader().then(
        (reader) => !gone && setPhoneReader(reader),
        () => !gone && setError('The reader couldn’t be loaded. Close Carrel and open it again.'),
      );
      return () => void (gone = true);
    }
    if (!file || (pdf && status.isPending)) return;
    client.fileLink(file).then(
      (link) => !gone && setSrc(link),
      (e) => !gone && setError(e instanceof Error ? e.message : 'The book couldn’t be opened.'),
    );
    return () => void (gone = true);
  }, [client, file, uri, linkAttempt, pdf, status.isPending, local]);
  const candidate = useMemo(() => {
    if (uri || !session || placeState !== 'ready' || !prefs.loaded) return null;
    if (local ? !phoneReader || !edition : !src) return null;
    const p = new URLSearchParams({
      ...(local ? { src: 'book', size: String(local.size) } : { src: src! }),
      edition: editionId,
      theme: prefs.theme,
      fontSize: String(prefs.size),
      flow: prefs.flow,
    });
    if (pdf) {
      p.set('format', 'pdf');
      if (prefs.pdfFit) p.set('fit', prefs.pdfFit);
      p.set('pictures', prefs.darkenPictures ? 'invert' : 'keep');
    }
    if (resume.current) {
      const { editionId: _e, ...l } = resume.current;
      p.set('start', JSON.stringify(l));
    } else if (hasHit) {
      p.set('href', params.href!);
      p.set('q', params.q!);
    } else if (params.start) {
      p.set('start', params.start);
    } else if (params.href) {
      p.set('start', JSON.stringify({ href: params.href }));
    } else {
      const last = local ? lastHere : progress.data;
      if (last?.locator) {
        const { editionId: _e, ...l } = last.locator;
        p.set('start', JSON.stringify(l));
      }
    }
    return `${local ? PHONE_READER : `${session.serverUrl}/reader/`}?${p.toString()}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri, session, src, placeState, prefs.loaded, phoneReader, edition]);
  useEffect(() => {
    if (!uri && candidate) setUri(candidate);
  }, [uri, candidate]);

  const retryPlace = () => {
    if (error) {
      setError(null);
      setLinkAttempt((attempt) => attempt + 1);
    }
    void progress.refetch();
  };

  /** Loads the page again, at the place where it was. */
  const openAgain = () => {
    resume.current = newest.current ?? resume.current;
    setError(null);
    setRemedy(null);
    setReady(false);
    setSrc(null);
    setUri(null);
    setLinkAttempt((attempt) => attempt + 1);
  };

  const download = () => {
    if (!file) return;
    client
      .fileLink(file)
      .then((link) => Linking.openURL(link))
      .catch((e: unknown) =>
        snack.show(e instanceof Error ? e.message : 'The file couldn’t be downloaded.'),
      );
  };

  const send = useCallback((cmd: Record<string, unknown>) => {
    web.current?.injectJavaScript(
      `window.carrel && window.carrel.handle(${JSON.stringify({ v: READER_MESSAGES, ...cmd })}); true;`,
    );
  }, []);

  const ra = useReadAlong({ book: book.data, ebookEditionId: editionId, send, ready });
  const playerState = usePlayerState();
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!params.readAlong || autoStarted.current || !ready || !ra.available) return;
    autoStarted.current = true;
    void ra.start(params.readAlong);
  }, [params.readAlong, ready, ra.available, ra]);
  // The headphones tapped while the book is still opening: start once it's ready (the button used to
  // be disabled until then, which looked like an ignored tap).
  const [readAlongAsked, setReadAlongAsked] = useState(false);
  useEffect(() => {
    if (!readAlongAsked || !ready || !ra.available || ra.starting) return;
    setReadAlongAsked(false);
    if (!ra.on) void ra.start('reading');
  }, [readAlongAsked, ready, ra.available, ra.starting, ra.on, ra]);
  const readAlongBusy = ra.starting || readAlongAsked;
  const onHeadphones = () => {
    if (ra.on) ra.stop();
    else if (ready && !ra.starting) void ra.start('reading');
    else setReadAlongAsked(true);
  };
  useEffect(() => {
    if (ra.error) snack.show(ra.error);
  }, [ra.error, snack]);
  const showChrome = chrome || ra.on || !!openingError;
  const paged = fixed || pdf || prefs.flow === 'paginated';
  // Pages mustn't be laid out again each time the bars come and go, so there the bars lie over the page.
  const overlay = paged && !ra.on && !openingError;
  // Once the book is open the bars get out of the way of the page they cover.
  useEffect(() => {
    if (!ready || !overlay) return;
    const t = setTimeout(() => setChrome(false), 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  const listenFromHere = () => {
    if (!selection) return;
    send({ type: 'clearSelection' });
    setSelection(null);
    void ra.start(selection);
  };

  const keep = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!pending.current) return;
    const { place: r, at } = pending.current;
    pending.current = null;
    known.current.push(r.fraction);
    places.keep(
      {
        locator: { ...r.locator, editionId },
        fraction: r.fraction,
        label: r.page ? `Page ${r.page}` : r.chapterLabel || r.chapterTitle || 'Reading',
        device: deviceName(),
      },
      at,
    );
  }, [editionId]);
  // The session can end before the moment to save has come.
  useEffect(() => places.beforeEnd(keep), [keep]);

  /** A book on the phone was opened without asking the server. If that has a later place, they may go there. */
  const offerPlace = useCallback(
    (found: Progress | null) => {
      if (!local || linkedPlace || !onScreen.current || !found) return;
      if (lastHere && Date.parse(found.updatedAt) <= Date.parse(lastHere.updatedAt)) return;
      if (known.current.some((f) => Math.abs(f - found.fraction) < 0.0001)) return;
      known.current.push(found.fraction);
      snack.show(`Last read on ${found.device ?? 'another device'}: ${found.label}`, {
        action: 'Go there',
        onAction: () => {
          const { editionId: _e, ...locator } = found.locator;
          send({ type: 'goTo', locator });
        },
      });
    },
    [local, linkedPlace, lastHere, snack, send],
  );
  // (`dataUpdatedAt`: the server has answered, so it can be asked.)
  const answered = ready ? book.dataUpdatedAt : 0;
  useEffect(() => {
    if (!local || linkedPlace || !answered) return;
    void lookUpPlace(client, editionId).then(offerPlace, () => {});
  }, [local, linkedPlace, answered, client, editionId, offerPlace]);

  const flush = useCallback(async () => {
    keep();
    const saved = await places.send(editionId);
    if (!saved) return;
    qc.setQueryData([key, 'progress', editionId], saved);
    savedOnce.current = true;
    offerPlace(saved);
  }, [editionId, keep, qc, key, offerPlace]);

  // Save on blur/unmount and when the app goes to the background.
  useFocusEffect(
    useCallback(() => {
      onScreen.current = true;
      return () => {
        onScreen.current = false;
        void flush().then(() => {
          if (savedOnce.current) {
            for (const k of ['book', 'library-home', 'progress'])
              void qc.invalidateQueries({ queryKey: [key, k] });
          }
        });
      };
    }, [flush, qc, key]),
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') void flush();
    });
    return () => sub.remove();
  }, [flush]);

  const hasMoved = (r: Relocate) => r.moved ?? Date.now() > quietUntil.current;

  /** They are here now: saved in a moment, or when they leave. */
  const reached = (r: Relocate) => {
    if (!isReading({ fraction: r.fraction, moved: hasMoved(r) })) return;
    pending.current = { place: r, at: places.moved() };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 2000);
  };

  const onMessage = (e: WebViewMessageEvent) => {
    if (!uri || !isFromReader(e.nativeEvent.url, uri)) return;
    let msg: { type: string; [k: string]: unknown };
    try {
      msg = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (typeof msg.v === 'number' && msg.v > READER_MESSAGES) {
      setError(
        'Your server has a newer reader. Update Carrel on this phone, then open the book again.',
      );
      return;
    }
    if (msg.type === 'readFile') {
      if (local && phoneReader)
        void answerReader(msg, { book: local.uri, pdfjs: phoneReader.pdfjs }).then((script) =>
          web.current?.injectJavaScript(script),
        );
      return;
    }
    newest.current = placeAfter(newest.current, msg);
    if (ra.onMessage(msg)) return;
    switch (msg.type) {
      case 'ready':
        setReady(true);
        // (A server from before fixed layouts doesn't say.)
        setFixed(msg.layout === 'fixed');
        quietUntil.current = Date.now() + (hasHit ? 2500 : 1500);
        break;
      case 'toc':
        setToc((msg.items as PdfTocItem[]) ?? []);
        break;
      case 'zoom':
        setZoom(msg as unknown as { fit: PdfFit; zoom: number; percent: number });
        break;
      case 'renewLink':
        // The link to the file runs out after a while, and a PDF is loaded as it is read.
        if (file)
          client.fileLink(file).then(
            (link) => send({ type: 'setSrc', src: link }),
            () => send({ type: 'setSrc' }), // (It asks again.)
          );
        break;
      case 'download':
        download();
        break;
      case 'follow': {
        const { page, href } = msg as unknown as { page: number; href: string };
        snack.show('Followed a link', {
          action: `Back to page ${page}`,
          onAction: () => send({ type: 'goTo', href }),
        });
        break;
      }
      case 'relocate': {
        const r = msg as unknown as Relocate;
        setLoc(r);
        if (overlay && ready && hasMoved(r)) setChrome(false);
        reached(r);
        break;
      }
      case 'move':
        // While a PDF scrolls, many times a second: only remembered, so that leaving saves the last place.
        reached(msg as unknown as Relocate);
        break;
      case 'matchResult':
        if (!msg.found) snack.show('Couldn’t find that passage on this page. It may be nearby.');
        break;
      case 'tap':
        if (!ra.on) setChrome((c) => !c);
        break;
      case 'selection':
        setSelection(
          typeof msg.cfi === 'string'
            ? { cfi: msg.cfi, href: typeof msg.href === 'string' ? msg.href : undefined }
            : null,
        );
        break;
      case 'error':
        setError(typeof msg.message === 'string' ? msg.message : 'The book couldn’t be opened.');
        if (local) setRemedy('again');
        else if (pdf)
          setRemedy(
            msg.problem === 'connection' || msg.problem === 'signed-out' ? 'again' : 'download',
          );
        break;
    }
  };

  const title = book.data?.title ?? edition?.title ?? '';
  const chapterLabel = loc?.chapterLabel || loc?.chapterTitle || '';
  const currentHref = loc?.locator.href?.split('#')[0];

  return (
    <View style={{ flex: 1, backgroundColor: pal.bg }}>
      <StatusBar style={prefs.theme === 'dark' ? 'light' : 'dark'} hidden={!showChrome} />
      {overlay ? <View style={{ height: topInset }} /> : null}
      {showChrome ? (
        <View
          style={[
            { paddingTop: topInset, backgroundColor: pal.bg },
            overlay
              ? { ...OVER, top: 0, borderBottomWidth: 1, borderBottomColor: pal.border }
              : null,
          ]}
        >
          <View className="h-16 flex-row items-center gap-1 px-1">
            <IconButton icon="back" label="Back" color={pal.text} onPress={() => router.back()} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${title}, ${chapterLabel}. ${pdf ? 'Contents' : 'Chapters'}`}
              onPress={() => setSheet('chapters')}
              disabled={!!openingError}
              className="min-h-12 min-w-0 flex-1 justify-center pl-1"
            >
              <Text variant="body-strong" numberOfLines={1} tone="none" style={{ color: pal.text }}>
                {title}
              </Text>
              <View className="flex-row items-center gap-1">
                <Text
                  variant="caption"
                  numberOfLines={1}
                  tone="none"
                  style={{ color: pal['text-muted'], flexShrink: 1 }}
                >
                  {chapterLabel || ' '}
                </Text>
                {openingError ? null : (
                  <Icon name="chevronDown" size={16} color={pal['text-muted']} />
                )}
              </View>
            </Pressable>
            {ra.available ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Read along with the audiobook"
                accessibilityState={{ selected: ra.on, busy: readAlongBusy }}
                onPress={onHeadphones}
                className="h-12 w-12 items-center justify-center rounded-full"
                style={{ backgroundColor: ra.on || readAlongBusy ? pal.tonal : 'transparent' }}
              >
                {readAlongBusy && !ra.on ? (
                  <ActivityIndicator size="small" color={pal.primary} />
                ) : (
                  <Icon name="headphones" size={24} color={ra.on ? pal.primary : pal.text} />
                )}
              </Pressable>
            ) : null}
            {openingError ? null : pdf ? (
              <IconButton
                icon="zoom"
                label="Page size and colour"
                color={pal.text}
                onPress={() => setSheet('text')}
              />
            ) : (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Text and theme"
                  onPress={() => setSheet('text')}
                  className="h-12 w-12 items-center justify-center"
                >
                  <Text
                    tone="none"
                    style={{ color: pal.text, fontSize: 20, lineHeight: 24, fontWeight: '600' }}
                  >
                    Aa
                  </Text>
                </Pressable>
                <IconButton
                  icon="search"
                  label="Search in book"
                  color={pal.text}
                  onPress={() => setSheet('search')}
                />
              </>
            )}
          </View>
        </View>
      ) : overlay ? null : (
        <View style={{ height: topInset }} />
      )}

      <View key="page" style={{ flex: 1 }}>
        {uri && !openingError ? (
          <AndroidWebView
            ref={web}
            source={local ? { html: phoneReader!.html, baseUrl: uri } : { uri }}
            onMessage={onMessage}
            originWhitelist={['*']}
            onShouldStartLoadWithRequest={({ url }) => {
              const to = readerLink(url, uri);
              if (to === 'outside') void Linking.openURL(url).catch(() => {});
              return to === 'stay';
            }}
            onNavigationStateChange={({ url }) => {
              // The phone doesn't wait long for the answer above, so a page can still slip through.
              if (readerLink(url, uri) !== 'stay') web.current?.goBack();
            }}
            javaScriptEnabled
            domStorageEnabled
            textZoom={100}
            overScrollMode="never"
            setSupportMultipleWindows={false}
            style={{ flex: 1, backgroundColor: pal.bg }}
            containerStyle={{ backgroundColor: pal.bg }}
            onRenderProcessGone={() => {
              // Android ends the page when memory runs out. It would stay blank.
              setError('The page was closed because your phone ran out of memory.');
              setRemedy('again');
            }}
            onError={(ev) => {
              if (!ready) setError(ev.nativeEvent.description || 'The reader couldn’t load.');
            }}
            onHttpError={(ev) => {
              if (!ready) setError(`The reader couldn’t load (HTTP ${ev.nativeEvent.statusCode}).`);
            }}
          />
        ) : null}
        {!ready && !openingError ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              inset: 0,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <ActivityIndicator color={pal.primary} />
          </View>
        ) : null}
        {openingError ? (
          <View className="gap-3 px-6 pt-10">
            <Text variant="heading" tone="none" style={{ color: pal.text }}>
              This book couldn’t be opened
            </Text>
            <Text tone="none" style={{ color: pal['text-muted'] }}>
              {openingError}
            </Text>
            {remedy === 'again' ? (
              <Button label="Open again" onPress={openAgain} />
            ) : remedy === 'download' || serverTooOld ? (
              <>
                <Text tone="none" style={{ color: pal['text-muted'] }}>
                  You can download it to open it in another app.
                </Text>
                <Button label="Download" onPress={download} />
                <Button label="Back to the book" onPress={() => router.back()} />
              </>
            ) : placeUnavailable ? (
              <Button label="Try again" onPress={retryPlace} disabled={progress.isFetching} />
            ) : (
              <Button label="Back to the book" onPress={() => router.back()} />
            )}
          </View>
        ) : null}
        {selection && ra.available && !ra.starting ? (
          <View
            pointerEvents="box-none"
            style={{ ...OVER, bottom: overlay && chrome ? 52 : 16, alignItems: 'center' }}
          >
            <Pressable
              accessibilityRole="button"
              onPress={listenFromHere}
              className="h-12 flex-row items-center gap-2 rounded-full px-6"
              style={{
                backgroundColor: pal['primary-fill'],
                boxShadow: '0 4px 16px rgba(0,0,0,0.2)',
              }}
            >
              <Icon name="headphones" size={20} color={pal['on-primary-fill']} />
              <Text variant="body-strong" tone="none" style={{ color: pal['on-primary-fill'] }}>
                Listen from here
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {ra.on ? (
        <View style={{ paddingBottom: insets.bottom, backgroundColor: pal.bg }}>
          <ReadAlongBar
            pal={pal}
            synced={ra.following && ra.current !== null}
            starting={ra.starting}
            onOpen={() => router.push({ pathname: '/player', params: { from: 'reader' } })}
            onSpeed={() => setSheet('speed')}
            onClose={ra.stop}
          />
        </View>
      ) : chrome ? (
        <View
          style={[
            { paddingBottom: insets.bottom, backgroundColor: pal.bg },
            overlay ? { ...OVER, bottom: 0, borderTopWidth: 1, borderTopColor: pal.border } : null,
          ]}
        >
          <View className="h-9 flex-row items-center justify-between px-4">
            <Text
              variant="label"
              tone="none"
              style={{ color: pal['text-muted'], fontWeight: '400' }}
            >
              {!loc
                ? ' '
                : loc.page
                  ? `Page ${loc.page} of ${loc.pageCount}`
                  : `${percent(loc.fraction)} of book`}
            </Text>
            <Text
              variant="label"
              tone="none"
              style={{ color: pal['text-muted'], fontWeight: '400' }}
            >
              {loc?.page
                ? `${percent(loc.fraction)} of book`
                : loc?.minutesLeftInChapter != null
                  ? loc.minutesLeftInChapter < 1
                    ? 'Less than a minute left in chapter'
                    : `About ${Math.round(loc.minutesLeftInChapter)} min left in chapter`
                  : ' '}
            </Text>
          </View>
        </View>
      ) : overlay ? null : (
        <View style={{ height: insets.bottom }} />
      )}
      {overlay ? <View style={{ height: insets.bottom }} /> : null}

      <PdfContentsSheet
        visible={pdf && sheet === 'chapters'}
        onClose={() => setSheet(null)}
        toc={toc}
        page={loc?.page}
        pageCount={loc?.pageCount}
        onPage={(page) => {
          setSheet(null);
          send({ type: 'goToPage', page });
        }}
        onPick={(href) => {
          setSheet(null);
          send({ type: 'goTo', href });
        }}
      />
      <Sheet
        visible={!pdf && sheet === 'chapters'}
        onClose={() => setSheet(null)}
        title="Chapters"
        note={toc?.length ? `${toc.length} in the table of contents` : undefined}
      >
        <ScrollView style={{ maxHeight: height * 0.6 }}>
          {toc?.length ? (
            toc.map((t, i) => {
              const on =
                !!currentHref &&
                t.href.split('#')[0] === currentHref &&
                (t.label === loc?.chapterTitle || !toc.some((o) => o.label === loc?.chapterTitle));
              return (
                <Pressable
                  key={`${t.href}-${i}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  onPress={() => {
                    setSheet(null);
                    send({ type: 'goTo', href: t.href });
                  }}
                  className="min-h-12 justify-center py-2 pr-6"
                  style={{ paddingLeft: 24 + Math.min(t.level, 3) * 16 }}
                >
                  <Text
                    variant={on ? 'body-strong' : 'body'}
                    tone={on ? 'primary' : 'default'}
                    numberOfLines={2}
                  >
                    {t.label}
                  </Text>
                </Pressable>
              );
            })
          ) : (
            <Text muted className="px-6 py-2">
              This book has no table of contents.
            </Text>
          )}
        </ScrollView>
      </Sheet>

      <Sheet
        visible={sheet === 'text'}
        onClose={() => setSheet(null)}
        title={fixed || pdf ? 'Page' : 'Text'}
      >
        <View className="gap-5 px-6">
          {pdf ? (
            <PdfSizeControls
              zoom={zoom}
              onZoom={(factor) => send({ type: 'zoomBy', factor })}
              onFit={(fit) => {
                prefs.setPdfFit(fit);
                send({ type: 'setFit', fit });
              }}
            />
          ) : fixed ? null : (
            <>
              <View className="gap-2">
                <Text variant="caption" style={{ fontWeight: '500' }}>
                  Size
                </Text>
                <View className="flex-row items-center gap-3">
                  <Button
                    label="Smaller"
                    size="sm"
                    disabled={prefs.size <= SIZES[0]!}
                    onPress={() => {
                      const n = SIZES[Math.max(0, SIZES.indexOf(prefs.size) - 1)]!;
                      prefs.setSize(n);
                      send({ type: 'setFontSize', size: n });
                    }}
                  />
                  <Text variant="body-strong" className="w-14 text-center">
                    {`${prefs.size} px`}
                  </Text>
                  <Button
                    label="Larger"
                    size="sm"
                    disabled={prefs.size >= SIZES[SIZES.length - 1]!}
                    onPress={() => {
                      const n = SIZES[Math.min(SIZES.length - 1, SIZES.indexOf(prefs.size) + 1)]!;
                      prefs.setSize(n);
                      send({ type: 'setFontSize', size: n });
                    }}
                  />
                </View>
              </View>
              <View className="gap-2">
                <Text variant="caption" style={{ fontWeight: '500' }}>
                  Layout
                </Text>
                <View className="flex-row gap-3" accessibilityRole="radiogroup">
                  {(['scrolled', 'paginated'] as const).map((f) => {
                    const on = prefs.flow === f;
                    return (
                      <Pressable
                        key={f}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: on }}
                        onPress={() => {
                          if (on) return;
                          prefs.setFlow(f);
                          send({ type: 'setFlow', flow: f });
                        }}
                        className="h-12 flex-1 items-center justify-center rounded-md"
                        style={{
                          borderWidth: on ? 2 : 1,
                          borderColor: on ? colors.primary : colors.border,
                        }}
                      >
                        <Text variant={on ? 'body-strong' : 'body'}>
                          {f === 'scrolled' ? 'Scroll' : 'Pages'}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text variant="caption" muted>
                  {paged
                    ? 'Tap the sides or swipe to turn the page. Tap the middle for the menus.'
                    : 'Scroll through each chapter. Tap the page to show or hide the menus.'}
                </Text>
              </View>
            </>
          )}
          <View className="gap-2">
            <Text variant="caption" style={{ fontWeight: '500' }}>
              {fixed ? 'Colour around the page' : 'Page colour'}
            </Text>
            <View className="flex-row gap-3" accessibilityRole="radiogroup">
              {(['light', 'sepia', 'dark'] as const).map((t) => {
                const p = paletteFor(t);
                const on = prefs.theme === t;
                return (
                  <Pressable
                    key={t}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                    onPress={() => {
                      prefs.setTheme(t);
                      send({ type: 'setTheme', theme: t });
                    }}
                    className="h-16 flex-1 items-center justify-center rounded-md"
                    style={{
                      backgroundColor: p.bg,
                      borderWidth: on ? 2 : 1,
                      borderColor: on ? p.primary : p.border,
                    }}
                  >
                    <Text tone="none" style={{ color: p.text, fontFamily: 'serif', fontSize: 17 }}>
                      {t === 'light' ? 'Light' : t === 'sepia' ? 'Sepia' : 'Dark'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
          {pdf && prefs.theme === 'dark' ? (
            <DarkenPictures
              on={prefs.darkenPictures}
              onChange={(on) => {
                prefs.setDarkenPictures(on);
                send({ type: 'setPictures', pictures: on ? 'invert' : 'keep' });
              }}
            />
          ) : null}
        </View>
      </Sheet>

      <ChoiceSheet
        visible={sheet === 'speed'}
        onClose={() => setSheet(null)}
        title="Playback speed"
        options={SPEEDS.map((v) => ({ value: String(v), label: `${v}×` }))}
        value={String(playerState.rate)}
        onChange={(v) => setRate(Number(v))}
      />

      <Sheet
        visible={sheet === 'search'}
        onClose={() => setSheet(null)}
        title="Search in this book"
      >
        <View className="px-6 pb-2">
          <SearchBox
            value={searchText}
            onChange={setSearchText}
            onSubmit={() => setSearchQ(searchText.trim())}
          />
        </View>
        <ScrollView style={{ maxHeight: height * 0.5 }} keyboardShouldPersistTaps="handled">
          {searchQ && search.isFetching && !search.data ? (
            <ActivityIndicator className="py-4" />
          ) : null}
          {searchQ && search.isError && !search.data ? (
            <Text muted className="px-6 py-2">
              {session?.ended
                ? 'Sign in again to search in this book.'
                : 'Searching in a book needs your server, and it can’t be reached now.'}
            </Text>
          ) : null}
          {searchQ && search.data ? (
            search.data.passages.length ? (
              <>
                <Text variant="group-label" muted className="px-6 pb-1 pt-2">
                  {`${search.data.passageTotalsByBook.reduce((n, t) => n + t.total, 0)} passages`}
                </Text>
                {search.data.passages.map((p) => (
                  <Pressable
                    key={`${p.href}#${p.para}`}
                    accessibilityRole="button"
                    onPress={() => {
                      setSheet(null);
                      quietUntil.current = Date.now() + 2500;
                      send({ type: 'goToFirstMatch', href: p.href, phrase: p.snippet });
                    }}
                    className="gap-0.5 px-6 py-3"
                  >
                    <Snippet html={p.snippet} numberOfLines={3} />
                    <Text variant="caption" muted>
                      {p.chapterLabel}
                    </Text>
                  </Pressable>
                ))}
              </>
            ) : (
              <View className="gap-1 px-6 py-2">
                <Text variant="body-strong">{`Nothing matches “${searchQ}”`}</Text>
                <Text variant="caption" muted>
                  Check the spelling, or try fewer words.
                </Text>
              </View>
            )
          ) : null}
        </ScrollView>
      </Sheet>
    </View>
  );
}

function SearchBox({
  value,
  onChange,
  onSubmit,
}: {
  value: string;
  onChange: (s: string) => void;
  onSubmit: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View className="h-[52px] flex-row items-center gap-2 rounded-full bg-surface-2 pl-4 pr-1">
      <Icon name="search" size={22} color={colors['text-muted']} />
      <TextInput
        autoFocus
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSubmit}
        placeholder="Words or a phrase"
        placeholderTextColor={colors['text-muted']}
        selectionColor={colors.primary}
        cursorColor={colors.primary}
        returnKeyType="search"
        autoCorrect={false}
        accessibilityLabel="Search in this book"
        style={{
          flex: 1,
          height: 48,
          fontFamily: FONT_FAMILY,
          fontSize: 16,
          color: colors.text,
          paddingVertical: 0,
          paddingHorizontal: 0,
        }}
      />
      {value ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Search"
          onPress={onSubmit}
          className="h-12 w-12 items-center justify-center"
        >
          <Icon name="chevronRight" size={22} color={colors.primary} />
        </Pressable>
      ) : null}
    </View>
  );
}
