import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import './styles.css';
import { queryClient, setUnauthorizedHandler, qk } from './lib/api';
import { router } from './router';
import { ReloadBar } from './components/ReloadBar';
import { SnackbarProvider } from './components/Snackbar';
import { setUpIOS } from './lib/ios';
import { sender } from './lib/upload';
import { places, setOtherPersonHandler } from './lib/places';
import { audio } from './audio/engine';

setUpIOS();

setUnauthorizedHandler(() => {
  const path = router.state.location.pathname;
  if (['/login', '/setup', '/code', '/invite'].includes(path)) return;
  // (The player's place is kept by this, until they sign in again.)
  places.signedOut();
  audio.close(false);
  sender.forget();
  queryClient.setQueryData(qk.me, null);
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'status' });
  void router.navigate({ to: '/login', search: { redirect: router.state.location.href } });
});

setOtherPersonHandler(() => {
  audio.close(false);
  sender.forget();
  // Everything on this page is still the other person's.
  location.reload();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SnackbarProvider>
        <RouterProvider router={router} />
        <ReloadBar />
      </SnackbarProvider>
    </QueryClientProvider>
  </StrictMode>,
);
