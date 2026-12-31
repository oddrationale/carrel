import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { audio } from '../audio/engine';
import { setAsking } from './ask';
import { signedOut } from './places';
import { sender } from './upload';

/** What this browser does once they are signed out: nothing of theirs stays, and the sign-in page opens. */
export function useLeave() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return async () => {
    audio.close(false);
    signedOut();
    setAsking({ open: false, chat: null });
    sender.forget();
    qc.clear();
    await navigate({ to: '/login', search: { redirect: undefined } });
  };
}
