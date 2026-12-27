import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { TokenScope } from '@carrel/shared';
import { api, errorMessage, queryClient } from '../lib/api';
import { PageLoading } from '../components/ui';
import { meQuery, signedOut } from '../lib/places';
import { audio } from '../audio/engine';
import { AuthFrame, FormError } from './auth';
import { ScopeChoice } from './connections';

/**
 * "Claude wants to use your library": where an app that signs in with OAuth sends the user. Shows who
 * is asking, which account it gets and where the browser goes next. Nothing happens until they choose.
 * An app Carrel doesn't know can call itself anything, so its name is never in the title.
 */
export function ConnectPage() {
  const { request } = useSearch({ from: '/authed/connect' });
  const navigate = useNavigate();
  const me = useQuery(meQuery);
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
      signedOut();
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
      <AuthFrame title="Can’t connect this app">
        <div className="flex flex-col gap-5">
          <FormError>
            {request
              ? errorMessage(asked.error)
              : 'This link is not complete. Start again from the app.'}
          </FormError>
          <Link to="/" className="btn btn-block">
            Go to Library
          </Link>
        </div>
      </AuthFrame>
    );
  const app = asked.data?.app;
  if (!app || me.isPending) return <PageLoading />;
  // After approving, keep the buttons off while the browser leaves.
  const busy = decide.isPending || decide.isSuccess || switchAccount.isPending;

  const named = app.name !== app.host ? `It calls itself “${app.name}”` : '';
  const from = app.host !== app.returnHost ? ` (${app.host})` : '';

  return (
    <AuthFrame
      title={`${app.unknown ? 'An unknown app' : app.name} wants to use your library`}
      sub={
        app.unknown
          ? `${named ? `${named}${from}. ` : ''}Carrel can’t confirm who made it.`
          : `From ${app.host}`
      }
    >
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
        {app.unknown && (
          <div className="rounded-[12px] border border-border px-4 py-2" data-testid="connect-goes">
            <p className="text-caption text-text-muted">
              {app.local ? 'Gives access to a program on this computer' : 'Gives access to'}
            </p>
            <p className="text-body font-bold break-all">{app.returnHost}</p>
          </div>
        )}
        <ScopeChoice scopes={asked.data!.scopes} value={scope} onChange={setPicked} />
        <p className="text-caption text-text-muted" data-testid="connect-return">
          {app.unknown ? (
            <>
              Only allow this if you started connecting this app yourself, and you trust{' '}
              {app.local ? 'the program' : 'this address'}. What it reads is sent there. You can
              disconnect it in Settings → Connections.
            </>
          ) : app.local ? (
            <>
              Only allow this if you started connecting {app.name} yourself, on this computer. What
              it reads is sent to a program on this computer (<b>{app.returnHost}</b>).
            </>
          ) : (
            <>
              Only allow this if you started connecting {app.name} yourself. What it reads is sent
              to <b>{app.returnHost}</b>. You can disconnect it in Settings → Connections.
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
