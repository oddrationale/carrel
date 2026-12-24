import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { TokenScope } from '@carrel/shared';
import { api, errorMessage, qk, queryClient } from '../lib/api';
import { PageLoading } from '../components/ui';
import { places } from '../lib/places';
import { audio } from '../audio/engine';
import { AuthFrame, FormError } from './auth';
import { ScopeChoice } from './connections';

/**
 * "Claude wants to use your library": where an app that signs in with OAuth sends the user. Shows who
 * is asking, which account it gets and where the browser goes next. Nothing happens until they choose.
 */
export function ConnectPage() {
  const { request } = useSearch({ from: '/authed/connect' });
  const navigate = useNavigate();
  const me = useQuery({ queryKey: qk.me, queryFn: api.me });
  const asked = useQuery({
    queryKey: ['connect', request],
    queryFn: () => api.oauthRequest(request!),
    enabled: !!request,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const [picked, setPicked] = useState<TokenScope | null>(null);
  const scope = picked ?? asked.data?.scopes[0] ?? 'read';
  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      api.decideOauthRequest({ request: request!, approve, ...(approve ? { scope } : {}) }),
    onSuccess: (r) => window.location.replace(r.redirectTo),
  });
  const switchAccount = useMutation({
    mutationFn: () => api.logout(),
    onSettled: async () => {
      audio.close(false);
      places.forget();
      queryClient.clear();
      await navigate({
        to: '/login',
        search: { redirect: `/connect?request=${encodeURIComponent(request ?? '')}` },
      });
    },
  });

  const bounce = asked.data?.redirectTo;
  useEffect(() => {
    if (bounce) window.location.replace(bounce);
  }, [bounce]);

  if (!request || asked.isError)
    return (
      <AuthFrame title="Carrel can’t connect this app">
        <div className="flex flex-col gap-5">
          <FormError>
            {request
              ? errorMessage(asked.error)
              : 'This link is incomplete. Start again from the app.'}
          </FormError>
          <Link to="/" className="btn btn-block">
            Go to your library
          </Link>
        </div>
      </AuthFrame>
    );
  const app = asked.data?.app;
  if (!app || me.isPending) return <PageLoading />;
  // After approving, keep the buttons off while the browser leaves.
  const busy = decide.isPending || decide.isSuccess || switchAccount.isPending;

  return (
    <AuthFrame title={`${app.name} wants to use your library`} sub={`From ${app.host}`}>
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-3 rounded-[12px] bg-surface-2 py-2 pr-2 pl-4">
          <div className="min-w-0 flex-1" data-testid="connect-account">
            <p className="text-caption text-text-muted">Your account</p>
            <p className="truncate text-body">{me.data?.user.name}</p>
            <p className="truncate text-caption text-text-muted">{me.data?.user.email}</p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-text"
            onClick={() => switchAccount.mutate()}
            disabled={busy}
          >
            Switch
          </button>
        </div>
        <ScopeChoice scopes={asked.data!.scopes} value={scope} onChange={setPicked} />
        <p className="text-caption text-text-muted" data-testid="connect-return">
          {app.local ? (
            <>
              This goes back to a program on this computer (<b>{app.returnHost}</b>). Only allow it
              if you just started connecting {app.name} yourself, on this computer.
            </>
          ) : (
            <>
              Only allow it if you just started connecting {app.name} yourself. You’ll go back to{' '}
              <b>{app.returnHost}</b>, and what it looks up is sent there. You can disconnect it at
              any time in Settings, Connections.
            </>
          )}
        </p>
        {decide.isError && <FormError>{errorMessage(decide.error)}</FormError>}
        <div className="flex gap-3">
          <button
            type="button"
            className="btn flex-1"
            onClick={() => decide.mutate(false)}
            disabled={busy}
            data-testid="connect-deny"
          >
            Don’t allow
          </button>
          <button
            type="button"
            className="btn btn-primary flex-1"
            onClick={() => decide.mutate(true)}
            disabled={busy}
            data-testid="connect-allow"
          >
            Allow
          </button>
        </div>
      </div>
    </AuthFrame>
  );
}
