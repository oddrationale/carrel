import {
  followReading,
  isFromReader,
  placeOfHighlight,
  readerLink,
  volumeButtonsTurn,
  type HighlightDraft,
  type Locator,
  type Moment,
  type Progress,
} from '@carrel/client';
import type { SearchHit, SelectionEvent } from '@carrel/reader';
import { dark, light, type Palette } from '@carrel/ui-tokens';
import { useQueryClient } from '@tanstack/react-query';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  FlatList,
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
import { hearingAgain, setRate } from '@/audio/nowPlaying';
import { useBook, useProgress, useQueryKey, useSearch } from '@/api/queries';
import { Button, IconButton } from '@/components/Button';
import { BookmarkSheet, ContentsTabs, useAddBookmark, useBookmarks } from '@/components/Bookmarks';
import { HighlightSheet, SelectionBar, useHighlights } from '@/components/Highlights';
import { Icon } from '@/components/Icon';
import {
  DarkenPictures,
  PdfContents,
  PdfSizeControls,
  type PdfFit,
  type PdfTocItem,
} from '@/components/PdfSheets';
import { ChoiceSheet, Sheet } from '@/components/Sheet';
import { Snippet, type SnippetText } from '@/components/Snippet';
import { SwitchRow } from '@/components/Switch';
import { FONT_FAMILY, Text } from '@/components/Text';
import { useReadingAwake } from '@/lib/awake';
import { percent, plural } from '@/lib/format';
import { placeAfter, readerPlaceState } from '@/lib/reader-place';
import { KEYS, storage } from '@/lib/storage';
import { useVolumeButtons } from '@/lib/volume-buttons';
import type { FoundPlace } from '@/offline/highlights';
import {
  answerReader,
  loadPhoneReader,
  PHONE_READER,
  type PhoneReader,
} from '@/offline/reader-page';
import { ReadAlongBar } from '@/readalong/ReadAlongBar';
import { useReadAlong } from '@/readalong/useReadAlong';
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
  /** They scrolled or went somewhere. Opening the book or zooming isn't reading. */
  moved: boolean;
}

interface FoundPassage {
  snippet: SnippetText;
  label: string | null;
  /** What tells the page to go there. */
  go: { type: string; href: string } & Record<string, unknown>;
}

/** What a PDF's page has found so far. */
interface Found {
  query: string;
  hits: Omit<SearchHit, 'cfi'>[];
  total: number;
  done: boolean;
  noText?: true;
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
  const [volumeButtons, setVolumeState] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void Promise.all([
      storage.get(KEYS.readerTheme),
      storage.get(KEYS.readerFontSize),
      storage.get(KEYS.readerFlow),
      storage.get(KEYS.readerPdfFit),
      storage.get(KEYS.readerPdfPictures),
      storage.get(KEYS.readerVolumeButtons),
    ])
      .then(([t, s, f, fit, pictures, volume]) => {
        if (t === 'light' || t === 'sepia' || t === 'dark') setThemeState(t);
        if (s && SIZES.includes(Number(s))) setSizeState(Number(s));
        if (f === 'paginated') setFlowState(f);
        if (fit === 'page' || fit === 'width') setPdfFitState(fit);
        if (pictures === 'invert') setDarkenState(true);
        if (volume === 'on') setVolumeState(true);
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
    volumeButtons,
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
    setVolumeButtons: (on: boolean) => {
      setVolumeState(on);
      storage.set(KEYS.readerVolumeButtons, on ? 'on' : 'off').catch(() => {});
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
  const { session, client, phone } = useSession();
  const { downloads, places } = phone;
  const snack = useSnackbar();
  const qc = useQueryClient();
  const key = useQueryKey();
  const book = useBook(params.bookId ?? downloads.bookOfEdition(editionId)?.id);
  const edition = book.data?.editions.find((e) => e.id === editionId);
  const pdf = edition?.format === 'pdf';
  /** The copy on this phone, if there is one now. It stays until the book is closed. */
  const [local] = useState(() => downloads.copy(editionId)?.files[0]);
  useEffect(() => (local ? downloads.hold(editionId) : undefined), [local, downloads, editionId]);
  const [phoneReader, setPhoneReader] = useState<PhoneReader | null>(null);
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
  /** The page takes steps: an older server's doesn't, and there the volume buttons stay as they are. */
  const [steps, setSteps] = useState(false);
  /** The page can search a PDF: an older server's can't. */
  const [canSearch, setCanSearch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What can be done about the error. */
  const [remedy, setRemedy] = useState<null | 'download' | 'again'>(null);
  const [sheet, setSheet] = useState<
    null | 'chapters' | 'bookmark' | 'highlight' | 'text' | 'search' | 'speed'
  >(null);
  const bookmarks = useBookmarks(editionId);
  /** The ones that are on the page, as the reader says. */
  const [here, setHere] = useState<string[]>([]);
  const marked = bookmarks.find((b) => here.includes(b.id));
  /** The bookmark that is named or deleted. */
  const [editing, setEditing] = useState('');
  const highlights = useHighlights(editionId);
  const { drawn, moved } = highlights;
  /** The highlight that is changed or deleted, or that gets its first note. */
  const [highlight, setHighlight] = useState<HighlightDraft | null>(null);
  const editHighlight = (h: HighlightDraft) => {
    setHighlight(h);
    setSheet('highlight');
  };
  const [searchText, setSearchText] = useState(params.q ? '' : '');
  const [searchQ, setSearchQ] = useState('');
  const search = useSearch(pdf ? '' : searchQ, params.bookId, 50);
  /** In a PDF the page searches, so that works without a connection too. */
  const [found, setFound] = useState<Found | null>(null);
  const searching = !!searchQ && (pdf ? !found?.done : search.isFetching && !search.data);
  const passages: FoundPassage[] = pdf
    ? (found?.hits ?? []).map(({ pre, match, post, chapterLabel, href }) => ({
        snippet: [pre, match, post].map((text, i) => ({ text, mark: i === 1 })),
        label: chapterLabel,
        go: { type: 'goTo', href, highlight: true },
      }))
    : ((searchQ && search.data?.passages) || []).map((p) => ({
        snippet: p.snippet,
        label: p.chapterLabel,
        go: { type: 'goToFirstMatch', href: p.href, phrase: p.snippet },
      }));
  const passageTotal = pdf
    ? (found?.total ?? 0)
    : (search.data?.passageTotalsByBook.reduce((n, t) => n + t.total, 0) ?? 0);

  /** Where they moved to, and when, until it is saved. */
  const pending = useRef<{ place: Relocate; at: Moment } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Opened at a search hit or citation: the reading place stays put until they read on from there. */
  const [isReading] = useState(() => followReading(linkedPlace));
  const savedOnce = useRef(false);
  /** Whether this page was asked for the highlights that moved here. */
  const looked = useRef(false);
  /** Where the reader is, by its last message. */
  const newest = useRef<Relocate['locator'] | null>(null);
  /** Opening the page again, where it was. */
  const resume = useRef<Relocate['locator'] | null>(null);
  /** Where this phone was last. A book on the phone opens there, without waiting for the server. */
  const [lastHere] = useState(() => (local && !linkedPlace ? phone.lastPlace(editionId) : null));
  const onScreen = useRef(true);
  /** The places that were on this screen, or were offered. */
  const known = useRef<number[]>([lastHere?.fraction ?? 0]);

  const pal = paletteFor(prefs.theme);
  const [selection, setSelection] = useState<SelectionEvent | null>(null);
  const [pageHeight, setPageHeight] = useState(0);
  // Hiding the status bar can take its inset away; the page mustn't move when it does.
  const [topInset, setTopInset] = useState(insets.top);
  if (insets.top > topInset) setTopInset(insets.top);

  // Build the URL once (theme and size changes go over the bridge so the page doesn't reload).
  // Wait for a fresh fetch: cached progress from an earlier visit may be behind what was saved since.
  const placeState = readerPlaceState(!!uri, linkedPlace || !!local || !!resume.current, progress);
  const placeUnavailable = placeState === 'failed';
  const openingError = error ?? (placeUnavailable ? 'Can’t load your place.' : null);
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
        () => !gone && setError('Can’t load the reader. Close and reopen Carrel.'),
      );
      return () => void (gone = true);
    }
    if (!file) return;
    client.fileLink(file).then(
      (link) => !gone && setSrc(link),
      (e) => !gone && setError(e instanceof Error ? e.message : 'Can’t open this book.'),
    );
    return () => void (gone = true);
  }, [client, file, uri, linkAttempt, local]);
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
    setSearchQ('');
    setFound(null);
    resume.current = newest.current ?? resume.current;
    setError(null);
    setRemedy(null);
    setReady(false);
    looked.current = false;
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
        snack.show(e instanceof Error ? e.message : 'Can’t download the file.'),
      );
  };

  const send = useCallback((cmd: Record<string, unknown>) => {
    web.current?.injectJavaScript(
      `window.carrel && window.carrel.handle(${JSON.stringify({ v: READER_MESSAGES, ...cmd })}); true;`,
    );
  }, []);

  useEffect(() => {
    if (!ready) return;
    const places = bookmarks.map(({ id, locator: { cfi, href } }) => ({ id, cfi, href }));
    send({ type: 'setBookmarks', bookmarks: places });
  }, [ready, bookmarks, send]);
  useEffect(() => {
    if (ready) send({ type: 'setHighlights', highlights: drawn });
  }, [ready, drawn, send]);
  useEffect(() => {
    if (!ready || looked.current || !moved.length) return;
    looked.current = true;
    send({ type: 'findHighlights', passages: moved });
  }, [ready, moved, send]);

  const ra = useReadAlong({ book: book.data, ebookEditionId: editionId, send, ready });
  const playerState = usePlayerState();
  const touched = useReadingAwake(ra.on && (playerState.playing || playerState.waiting));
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
  useVolumeButtons(
    volumeButtonsTurn({
      on: prefs.volumeButtons,
      book: ready && steps && !openingError,
      sheet: sheet !== null,
      audio: playerState.playing || playerState.waiting || readAlongBusy,
    }),
    (dir) => {
      touched();
      send({ type: 'step', dir });
    },
  );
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
  const unselect = () => {
    send({ type: 'clearSelection' });
    setSelection(null);
  };
  const canListen = ra.available && !ra.starting;
  // (An older server's page doesn't say all that a highlight needs.)
  const selected = highlights.canAdd &&
    selection?.highlight && { text: selection.text, highlight: selection.highlight };
  /** The bar for what is selected: at the foot, or at the top when the text is there. */
  const barAt = () => {
    const bars = overlay && chrome;
    const [foot, high] = [bars ? 52 : 16, 72];
    const { top, bottom } = selection?.at ?? { top: 0, bottom: 0 };
    const isLow = bottom * pageHeight > pageHeight - foot - high && top * pageHeight > high;
    return isLow ? { top: bars ? 80 : 16 } : { bottom: foot };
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
  }, [places, editionId]);
  // The session can end before the moment to save has come.
  useEffect(() => places.beforeEnd(keep), [places, keep]);

  /** A book on the phone was opened without asking the server. If that has a later place, they may go there. */
  const offerPlace = useCallback(
    (found: Progress | null) => {
      if (!local || linkedPlace || !onScreen.current || !found) return;
      if (lastHere && Date.parse(found.updatedAt) <= Date.parse(lastHere.updatedAt)) return;
      if (known.current.some((f) => Math.abs(f - found.fraction) < 0.0001)) return;
      known.current.push(found.fraction);
      snack.show(`Last read on ${found.device ?? 'another device'}: ${found.label}`, {
        action: 'Go',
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
    void phone.lookUpPlace(client, editionId).then(offerPlace, () => {});
  }, [local, linkedPlace, answered, client, phone, editionId, offerPlace]);

  const flush = useCallback(async () => {
    keep();
    const saved = await places.send(editionId);
    if (!saved) return;
    qc.setQueryData([key, 'progress', editionId], saved);
    savedOnce.current = true;
    offerPlace(saved);
  }, [places, editionId, keep, qc, key, offerPlace]);

  // Save on blur/unmount and when the app goes to the background.
  useFocusEffect(
    useCallback(() => {
      onScreen.current = true;
      return () => {
        onScreen.current = false;
        void flush().then(() => {
          if (savedOnce.current) {
            for (const k of ['book', 'library-home', 'places', 'progress'])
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

  /** Back. The reader tells of a scroll a moment later, and the page is gone then: it is asked first. */
  const leaving = useRef(false);
  const leave = useCallback(() => {
    if (leaving.current || !router.canGoBack()) return leaving.current;
    leaving.current = true;
    send({ type: 'flush' });
    setTimeout(() => router.back(), 150);
    return true;
  }, [send]);
  useFocusEffect(
    useCallback(() => {
      const handler = BackHandler.addEventListener('hardwareBackPress', leave);
      return () => handler.remove();
    }, [leave]),
  );

  /** They are here now: saved in a moment, or when they leave. */
  const reached = (r: Relocate) => {
    // (The voice goes back a little after a pause; their reading place doesn't.)
    if (ra.on && hearingAgain()) return;
    if (!isReading({ fraction: r.fraction, moved: r.moved })) return;
    pending.current = { place: r, at: places.moved() };
    if (timer.current) clearTimeout(timer.current);
    // (In the background nothing waits: Android may end the app.)
    if (AppState.currentState !== 'active') void flush();
    else timer.current = setTimeout(() => void flush(), 2000);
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
      setError('Update Carrel to open this book.');
      return;
    }
    if (msg.type === 'readFile') {
      if (local && phoneReader)
        void answerReader(msg, { book: local.uri, pdfjs: phoneReader.pdfjs }).then((script) =>
          web.current?.injectJavaScript(script),
        );
      return;
    }
    // A page turn or scroll that no touch on this screen made (a key of a keyboard, for one).
    if (msg.type === 'relocate' || msg.type === 'move') touched();
    newest.current = placeAfter(newest.current, msg);
    if (ra.onMessage(msg)) return;
    switch (msg.type) {
      case 'ready':
        setReady(true);
        setFixed(msg.layout === 'fixed');
        setSteps(msg.step === true);
        setCanSearch(msg.search === true);
        break;
      case 'bookmarks':
        setHere(msg.here as string[]);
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
        const { page, href, hit } = msg as unknown as { page: number; href: string; hit?: number };
        snack.show(hit ? `Page ${hit}` : 'Followed a link', {
          action: `Back to page ${page}`,
          onAction: () => send({ type: 'goTo', href }),
        });
        break;
      }
      case 'searchResults':
        if (msg.query === searchQ) setFound(msg as unknown as Found);
        break;
      case 'relocate': {
        const r = msg as unknown as Relocate;
        setLoc(r);
        if (overlay && ready && r.moved) setChrome(false);
        reached(r);
        break;
      }
      case 'move':
        // While a PDF scrolls, many times a second: only remembered, so that leaving saves the last place.
        reached(msg as unknown as Relocate);
        break;
      case 'matchResult':
        if (!msg.found) snack.show('Can’t find the passage. It may be nearby.');
        break;
      case 'tap':
        if (!ra.on) setChrome((c) => !c);
        break;
      case 'selection':
        setSelection(msg.text ? (msg as unknown as SelectionEvent) : null);
        break;
      case 'highlightTap': {
        const tapped = highlights.list.find((h) => h.id === msg.id);
        if (tapped) editHighlight(tapped);
        break;
      }
      case 'highlightsFound':
        try {
          phone.highlights.found(editionId, msg.found as FoundPlace[]);
        } catch {
          // The phone is full. The next time the book is opened, they are looked for again.
        }
        break;
      case 'error':
        setError(typeof msg.message === 'string' ? msg.message : 'Can’t open this book.');
        if (local) setRemedy('again');
        else if (pdf)
          setRemedy(
            msg.problem === 'connection' || msg.problem === 'signed-out' ? 'again' : 'download',
          );
        break;
    }
  };

  const editBookmark = (id: string) => {
    setEditing(id);
    setSheet('bookmark');
  };
  const addBookmark = useAddBookmark(editionId, editBookmark);

  const startSearch = (query: string) => {
    setSearchQ(query);
    if (!pdf) return;
    setFound(null);
    send(query ? { type: 'search', query } : { type: 'clearSearch' });
  };
  const closeSearch = () => {
    setSheet(null);
    if (pdf && searching) startSearch('');
  };

  const title = book.data?.title ?? edition?.title ?? '';
  const chapterLabel = loc?.chapterLabel || loc?.chapterTitle || '';
  const currentHref = loc?.locator.href?.split('#')[0];

  return (
    // (Touches on the page come by here too.)
    <View style={{ flex: 1, backgroundColor: pal.bg }} onTouchStart={touched}>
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
            <IconButton icon="back" label="Back" color={pal.text} onPress={leave} />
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
            {openingError ? null : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={marked ? 'Edit bookmark' : 'Add bookmark'}
                disabled={!loc}
                onPress={() => (marked ? editBookmark(marked.id) : loc && addBookmark(loc))}
                className="h-12 w-12 items-center justify-center rounded-full"
                style={{ backgroundColor: marked ? pal.tonal : 'transparent' }}
              >
                <Icon
                  name={marked ? 'bookmarkFilled' : 'bookmark'}
                  size={24}
                  color={marked ? pal.primary : pal.text}
                />
              </Pressable>
            )}
            {openingError ? null : pdf ? (
              <IconButton
                icon="zoom"
                label="Page size and colour"
                color={pal.text}
                onPress={() => setSheet('text')}
              />
            ) : (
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
            )}
            {openingError || (pdf && !canSearch) ? null : (
              <IconButton
                icon="search"
                label="Search in book"
                color={pal.text}
                onPress={() => setSheet('search')}
              />
            )}
          </View>
        </View>
      ) : overlay ? null : (
        <View style={{ height: topInset }} />
      )}

      <View
        key="page"
        style={{ flex: 1 }}
        onLayout={(e) => setPageHeight(e.nativeEvent.layout.height)}
      >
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
              setError('The phone ran out of memory.');
              setRemedy('again');
            }}
            onError={(ev) => {
              if (!ready) setError(ev.nativeEvent.description || 'Can’t load the reader.');
            }}
            onHttpError={(ev) => {
              if (!ready) setError(`Can’t load the reader (HTTP ${ev.nativeEvent.statusCode}).`);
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
              Can’t open this book
            </Text>
            <Text tone="none" style={{ color: pal['text-muted'] }}>
              {openingError}
            </Text>
            {remedy === 'again' ? (
              <Button label="Open again" onPress={openAgain} />
            ) : remedy === 'download' ? (
              <>
                <Button label="Download" onPress={download} />
                <Button label="Back to book" onPress={() => router.back()} />
              </>
            ) : placeUnavailable ? (
              <Button label="Try again" onPress={retryPlace} disabled={progress.isFetching} />
            ) : (
              <Button label="Back to book" onPress={() => router.back()} />
            )}
          </View>
        ) : null}
        {selection && (selected || canListen) ? (
          <View
            pointerEvents="box-none"
            style={{ ...OVER, ...barAt(), left: 8, right: 8, alignItems: 'center' }}
          >
            <SelectionBar
              pal={pal}
              onColor={
                selected
                  ? (color) => {
                      if (highlights.add(selected, color)) unselect();
                    }
                  : undefined
              }
              onNote={() => {
                if (selected) editHighlight(highlights.draft(selected));
                unselect();
              }}
              onListen={
                canListen
                  ? () => {
                      unselect();
                      void ra.start(selection);
                    }
                  : undefined
              }
            />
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

      <Sheet visible={sheet === 'chapters'} onClose={() => setSheet(null)} title={title}>
        <ContentsTabs
          label={pdf ? 'Contents' : 'Chapters'}
          bookmarks={bookmarks}
          onPick={({ locator: { editionId: _e, ...locator } }) => {
            setSheet(null);
            send({ type: 'goTo', locator });
          }}
          onEdit={(b) => editBookmark(b.id)}
          highlights={
            highlights.list.length || (highlights.canAdd && !fixed)
              ? {
                  list: highlights.list,
                  onPick: (h) => {
                    setSheet(null);
                    send({ type: 'goTo', locator: placeOfHighlight(h) });
                  },
                  onEdit: editHighlight,
                }
              : undefined
          }
        >
          {pdf ? (
            <PdfContents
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
          ) : (
            <ScrollView style={{ maxHeight: height * 0.6 }}>
              {toc?.length ? (
                toc.map((t, i) => {
                  const on =
                    !!currentHref &&
                    t.href.split('#')[0] === currentHref &&
                    (t.label === loc?.chapterTitle ||
                      !toc.some((o) => o.label === loc?.chapterTitle));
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
                  No chapters.
                </Text>
              )}
            </ScrollView>
          )}
        </ContentsTabs>
      </Sheet>
      <BookmarkSheet
        visible={sheet === 'bookmark'}
        bookmark={bookmarks.find((b) => b.id === editing)}
        onClose={() => setSheet(null)}
      />
      <HighlightSheet
        visible={sheet === 'highlight'}
        highlight={highlight}
        onClose={() => setSheet(null)}
      />

      <Sheet
        visible={sheet === 'text'}
        onClose={() => setSheet(null)}
        title={fixed || pdf ? 'Page' : 'Text'}
        scroll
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
          <SwitchRow
            label="Volume buttons turn pages"
            on={prefs.volumeButtons}
            onChange={prefs.setVolumeButtons}
          />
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

      <Sheet visible={sheet === 'search'} onClose={closeSearch} title="Search in book">
        <View className="px-6 pb-2">
          <SearchBox
            value={searchText}
            onChange={setSearchText}
            onSubmit={() => startSearch(searchText.trim())}
          />
        </View>
        <FlatList
          style={{ maxHeight: height * 0.5 }}
          keyboardShouldPersistTaps="handled"
          data={passages}
          keyExtractor={(_, i) => String(i)}
          ListHeaderComponent={
            passages.length ? (
              <Text variant="group-label" muted className="px-6 pb-1 pt-2">
                {plural(passageTotal, 'passage')}
              </Text>
            ) : undefined
          }
          ListFooterComponent={
            searching ? (
              <ActivityIndicator className="py-4" />
            ) : searchQ && !pdf && search.isError && !search.data ? (
              <Text muted className="px-6 py-2">
                {session?.ended ? 'Sign in again to search.' : 'Can’t search offline.'}
              </Text>
            ) : (pdf ? found : searchQ && search.data) && !passages.length ? (
              <Text variant="body-strong" className="px-6 py-2">
                {found?.noText ? 'This PDF has no text.' : `No results for “${searchQ}”`}
              </Text>
            ) : undefined
          }
          renderItem={({ item: { snippet, label, go } }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setSheet(null);
                // (In a PDF the bars would lie over what was found.)
                if (pdf) setChrome(false);
                send(go);
              }}
              className="gap-0.5 px-6 py-3"
            >
              <Snippet html={snippet} ellipsis={!pdf} numberOfLines={3} />
              <Text variant="caption" muted>
                {label}
              </Text>
            </Pressable>
          )}
        />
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
        placeholder="Search in book"
        placeholderTextColor={colors['text-muted']}
        selectionColor={colors.primary}
        cursorColor={colors.primary}
        returnKeyType="search"
        autoCorrect={false}
        accessibilityLabel="Search in book"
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
