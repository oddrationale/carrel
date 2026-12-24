import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, X } from 'lucide-react';
import type { MeResponse } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { ago } from '../lib/format';
import { useSnack } from './Snackbar';
import { meQuery } from '../lib/places';

/** Says, until it's put away, that whoever runs the server made a link that signs in to your account. */
export function HelpedNote() {
  const qc = useQueryClient();
  const say = useSnack();
  const me = useQuery(meQuery);
  const seen = useMutation({
    mutationFn: () => api.helpSeen(),
    onSuccess: () => qc.setQueryData<MeResponse>(qk.me, (old) => old && { user: old.user }),
    onError: (e) => say(errorMessage(e)),
  });
  if (!me.data?.helpedAt) return null;
  return (
    <aside
      className="tonal-card mb-6 flex items-start gap-3 py-3 pr-1 pl-4"
      aria-label="A sign-in link was made for your account"
      data-testid="helped-note"
    >
      <KeyRound size={22} strokeWidth={1.75} className="mt-0.5 flex-none" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-body">
          Whoever runs this server made a link that signs in to your account,{' '}
          {ago(me.data.helpedAt)}.
        </p>
        <p className="mt-1 text-caption">
          If you asked for it, everything is fine. If you didn’t, ask them about it, and look for a
          device that isn’t yours.
        </p>
        <Link to="/settings/devices" className="btn btn-sm btn-text -ml-3">
          Look at my devices
        </Link>
      </div>
      <button
        type="button"
        className="iconbtn -mt-2"
        onClick={() => seen.mutate()}
        disabled={seen.isPending}
        aria-label="Close, and don’t show this again on this device"
      >
        <X size={20} />
      </button>
    </aside>
  );
}
