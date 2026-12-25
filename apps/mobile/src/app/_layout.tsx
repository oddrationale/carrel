import '../global.css';

import { QueryClientProvider } from '@tanstack/react-query';
import {
  DarkTheme,
  DefaultTheme,
  router,
  Stack,
  ThemeProvider as NavThemeProvider,
  usePathname,
} from 'expo-router';
import { sawPage } from '@carrel/client';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { queryClient } from '@/api/query-client';
import { ServerEvents } from '@/api/ServerEvents';
import { configureAudio } from '@/audio';
import { setOnListenedElsewhere, setOnProgressSaved, stopStreaming } from '@/audio/nowPlaying';
import { BookSelectionProvider } from '@/components/BookSelection';
import { UpdateNeeded } from '@/components/UpdateNeeded';
import { WhoSeesProvider } from '@/components/WhoSeesSheet';
import { sender, useSending } from '@/lib/uploads';
import { setOnPhoneFull } from '@/offline';
import { useOffline } from '@/offline/hooks';
import { useAppTooOld } from '@/session/appVersion';
import { SnackbarProvider, useSnackbar } from '@/ui/Snackbar';
import { SessionProvider, useSession } from '@/session/SessionProvider';
import { ThemeProvider, useTheme } from '@/theme/ThemeProvider';

SplashScreen.preventAutoHideAsync().catch(() => {});
configureAudio();
// After a listening save on pause, refresh what shows listening progress.
setOnProgressSaved(() => {
  for (const k of ['library-home', 'places', 'book', 'progress'])
    void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[1] === k });
});

function RootStack() {
  const { scheme, colors, ready } = useTheme();
  const { status, session } = useSession();
  const tooOld = useAppTooOld();

  useEffect(() => {
    if (ready && status !== 'loading') SplashScreen.hideAsync().catch(() => {});
  }, [ready, status]);

  // Signed out, perhaps from another device: leave whatever page is open.
  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (wasSignedIn.current && status === 'signedOut') {
      if (router.canDismiss()) router.dismissAll();
      router.replace('/connect');
    }
    wasSignedIn.current = status === 'signedIn';
  }, [status]);

  const navTheme = useMemo(() => {
    const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: colors.bg,
        card: colors.surface,
        text: colors.text,
        border: colors.border,
        primary: colors.primary,
      },
    };
  }, [scheme, colors]);

  if (!ready || status === 'loading') return null;
  if (tooOld)
    return (
      <>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        <UpdateNeeded />
      </>
    );

  return (
    <NavThemeProvider value={navTheme}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      {status === 'signedIn' ? <ServerEvents /> : null}
      <AwakeWhileBusy />
      <TellWhenFull />
      <ListenedElsewhere />
      <SawPage />
      <BookSelectionProvider key={session ? `${session.serverUrl}:${session.user.id}` : status}>
        <WhoSeesProvider>
          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: colors.bg },
              animation: 'fade_from_bottom',
            }}
          >
            <Stack.Screen name="index" />
            <Stack.Screen name="connect" />
            <Stack.Screen name="sign-in" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="book/[id]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="books" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="choose" options={{ animation: 'slide_from_bottom' }} />
            <Stack.Screen name="pick" options={{ animation: 'slide_from_bottom' }} />
            <Stack.Screen name="downloads" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="shelves" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="series" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="authors" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="reader/[editionId]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="player" options={{ animation: 'slide_from_bottom' }} />
            <Stack.Screen name="deck/[id]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="notes/[id]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="review" options={{ animation: 'slide_from_bottom' }} />
            <Stack.Screen name="sources" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="attention" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="connections" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="devices" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="people" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="report" options={{ animation: 'slide_from_right' }} />
          </Stack>
        </WhoSeesProvider>
      </BookSelectionProvider>
    </NavThemeProvider>
  );
}

/** For "Report a problem", which names the kind of page that was open before it. */
function SawPage() {
  const path = usePathname();
  useEffect(() => sawPage(path), [path]);
  return null;
}

/** Android stops the app soon after the screen goes off, and with it a download or an upload. */
function AwakeWhileBusy() {
  const downloads = useOffline();
  useSending();
  const busy = downloads.busy || sender.busy();
  useEffect(() => {
    if (!busy) return;
    void activateKeepAwakeAsync('downloads').catch(() => {});
    return () => void deactivateKeepAwake('downloads').catch(() => {});
  }, [busy]);
  return null;
}

function TellWhenFull() {
  const snack = useSnackbar();
  useEffect(() => {
    setOnPhoneFull(() =>
      snack.show('Can’t save your place: this phone is full. Free up some space.'),
    );
    return () => setOnPhoneFull(null);
  }, [snack]);
  return null;
}

/** Offers a later place from another device. The audiobook stays where it is until they say so. */
function ListenedElsewhere() {
  const snack = useSnackbar();
  useEffect(() => {
    setOnListenedElsewhere(({ device, label }, goThere) =>
      snack.show(`Last listened on ${device ?? 'another device'}: ${label}`, {
        action: 'Go',
        onAction: goThere,
      }),
    );
    return () => setOnListenedElsewhere(null);
  }, [snack]);
  return null;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <SessionProvider
            onSignedOut={() => queryClient.clear()}
            onSessionEnded={() => {
              stopStreaming();
              // (Someone else can sign in next. What is on the phone doesn't come from here.)
              queryClient.clear();
            }}
            onServerChanged={() => {
              stopStreaming();
              queryClient.clear();
            }}
          >
            <SnackbarProvider>
              <RootStack />
            </SnackbarProvider>
          </SessionProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
