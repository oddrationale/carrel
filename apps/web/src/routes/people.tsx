import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  CircleAlert,
  Ellipsis,
  KeyRound,
  Mail,
  Undo2,
  User,
  UserX,
} from 'lucide-react';
import {
  onlyTheirsLine,
  type Invitation,
  type InviteResponse,
  type OneTimeCode,
  type PersonOnServer,
} from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { Dialog } from '../components/Dialog';
import { MenuButton } from '../components/Menu';
import { CodeToPassOn } from '../components/OneTimeCode';
import { useSnack } from '../components/Snackbar';
import { PageLoading, Segmented, Spinner } from '../components/ui';
import { ago, bytes, day } from '../lib/format';

/** One line for Settings: "Just you", "3 people, 1 invited". */
export function peopleLine(d: { people: PersonOnServer[]; invitations: Invitation[] } | undefined) {
  if (!d) return ' ';
  const here = d.people.filter((p) => !p.removedAt).length;
  const invited = d.invitations.length ? `, ${d.invitations.length} invited` : '';
  return `${here === 1 ? 'Just you' : `${here} people`}${invited}`;
}

/** Settings → People, for whoever runs the server: who has a library here, inviting them and removing them. */
export function PeoplePage() {
  const data = useQuery({ queryKey: qk.people, queryFn: api.people });
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<PersonOnServer | null>(null);
  const [helping, setHelping] = useState<PersonOnServer | null>(null);
  const [takingBack, setTakingBack] = useState<Invitation | null>(null);
  const qc = useQueryClient();
  const say = useSnack();
  const back = useMutation({
    mutationFn: (p: PersonOnServer) => api.bringBack(p.id),
    onSuccess: (_r, p) => say(`${p.name} is back, and can sign in again.`),
    onError: (e) => say(errorMessage(e)),
    onSettled: () => refresh(qc),
  });

  if (data.isPending) return <PageLoading />;
  if (!data.data) return <p className="text-body text-danger">{errorMessage(data.error)}</p>;
  const { people, invitations, canSend } = data.data;
  const here = people.filter((p) => !p.removedAt);
  const gone = people.filter((p) => p.removedAt);

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-2">
      <div className="-mx-2 -mt-2 flex items-center lg:-mt-4">
        <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
          <ChevronLeft size={24} />
        </Link>
      </div>
      <h1 className="text-display">People</h1>

      <section aria-labelledby="here-h">
        <h2 id="here-h" className="group-label">
          On this server
        </h2>
        <p className="-mt-1 mb-3 text-caption text-text-muted">
          Everyone has a library of their own. They see that, and the books that people here share.
        </p>
        <div className="card divide-y divide-border">
          {here.map((p) => (
            <PersonRow
              key={p.id}
              person={p}
              canSend={canSend}
              onHelp={() => setHelping(p)}
              onRemove={() => setRemoving(p)}
            />
          ))}
        </div>
        <button
          type="button"
          className="btn btn-sm mt-4"
          onClick={() => setInviting(true)}
          data-testid="invite"
        >
          Invite someone
        </button>
      </section>

      {invitations.length > 0 && (
        <section aria-labelledby="invited-h">
          <h2 id="invited-h" className="group-label">
            Invited
          </h2>
          <div className="card divide-y divide-border">
            {invitations.map((i) => (
              <div
                key={i.id}
                className="flex min-h-[72px] items-center gap-4 py-3 pr-2 pl-4"
                data-testid="invitation-row"
              >
                <span className="flex w-6 flex-none justify-center text-text-muted">
                  <Mail size={22} strokeWidth={1.75} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body">{i.name}</p>
                  <p className="text-caption break-words text-text-muted">
                    {i.mailed ? `Sent to ${i.email}` : (i.email ?? 'You passed it on yourself')} ·
                    works until {day(i.expiresAt)}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-text !text-danger"
                  onClick={() => setTakingBack(i)}
                  aria-label={`Take back the invitation for ${i.name}`}
                >
                  Take back
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {gone.length > 0 && (
        <section aria-labelledby="gone-h">
          <h2 id="gone-h" className="group-label">
            Removed
          </h2>
          <div className="card divide-y divide-border">
            {gone.map((p) => (
              <div
                key={p.id}
                className="flex min-h-[72px] flex-wrap items-center gap-x-4 gap-y-2 py-3 pr-3 pl-4"
                data-testid="removed-row"
              >
                <span className="flex w-6 flex-none justify-center text-text-muted">
                  <UserX size={22} strokeWidth={1.75} />
                </span>
                <div className="min-w-0 flex-[1_1_200px]">
                  <p className="truncate text-body">{p.name}</p>
                  <p className="text-caption text-text-muted">
                    {new Date(p.keptUntil!) > new Date()
                      ? `You can bring them back until ${day(p.keptUntil!)}. After that, their private data is deleted for good.`
                      : 'It’s too late to bring them back. Their private data will be deleted for good.'}
                  </p>
                </div>
                {new Date(p.keptUntil!) > new Date() && (
                  <button
                    type="button"
                    className="btn btn-sm flex-none"
                    onClick={() => back.mutate(p)}
                    disabled={back.isPending}
                    aria-label={`Bring back ${p.name}`}
                  >
                    <Undo2 size={18} /> Bring back
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {inviting && <InviteDialog canSend={canSend} onClose={() => setInviting(false)} />}
      <RemoveDialog person={removing} onClose={() => setRemoving(null)} />
      {helping && (
        <HelpDialog person={helping} canSend={canSend} onClose={() => setHelping(null)} />
      )}
      <TakeBackDialog invitation={takingBack} onClose={() => setTakingBack(null)} />
    </div>
  );
}

const refresh = (qc: ReturnType<typeof useQueryClient>) =>
  qc.invalidateQueries({ queryKey: qk.people });

function PersonRow({
  person: p,
  canSend,
  onHelp,
  onRemove,
}: {
  person: PersonOnServer;
  canSend: boolean;
  onHelp: () => void;
  onRemove: () => void;
}) {
  const you = p.role === 'owner';
  return (
    <div className="flex min-h-[72px] items-center gap-4 py-3 pr-2 pl-4" data-testid="person-row">
      <span className="flex w-6 flex-none justify-center text-text-muted">
        <User size={22} strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-body">
          {p.name}
          {you && <span className="text-text-muted"> (you, running this server)</span>}
        </p>
        <p className="truncate text-caption text-text-muted">{p.email}</p>
        <p className="text-caption text-text-muted">
          {p.lastSeenAt ? `Last here ${ago(p.lastSeenAt)}` : 'Signed in nowhere'} ·{' '}
          {bytes(p.sizeBytes)}
        </p>
        {!you && canSend && !p.emailConfirmed && (
          <p className="flex items-start gap-1.5 text-caption text-warning">
            <CircleAlert size={15} className="mt-0.5 flex-none" /> Address not confirmed, so they
            can’t sign in by email yet.
          </p>
        )}
      </div>
      {!you && (
        <MenuButton label={`Options for ${p.name}`} icon={<Ellipsis size={22} />}>
          {(close) => (
            <>
              <button role="menuitem" type="button" onClick={() => (close(), onHelp())}>
                <KeyRound size={20} strokeWidth={1.75} /> Help them sign in
              </button>
              <button
                role="menuitem"
                type="button"
                className="danger"
                onClick={() => (close(), onRemove())}
              >
                <UserX size={20} strokeWidth={1.75} /> Remove
              </button>
            </>
          )}
        </MenuButton>
      )}
    </div>
  );
}

/** Who it's for and how it gets there, and then the code and link, once. */
function InviteDialog({ canSend, onClose }: { canSend: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const say = useSnack();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [how, setHow] = useState<'mail' | 'self'>(canSend ? 'mail' : 'self');
  const [errors, setErrors] = useState<{ name?: string; email?: string; form?: string }>({});
  const [made, setMade] = useState<(InviteResponse & { code: OneTimeCode }) | null>(null);
  const invite = useMutation({
    mutationFn: () =>
      api.invite({
        name: name.trim(),
        ...(email.trim() ? { email: email.trim() } : {}),
        ...(how === 'mail' ? { send: true } : {}),
      }),
    onSuccess: ({ invitation, code }) => {
      if (code) return setMade({ invitation, code });
      say(`The invitation is on its way to ${invitation.email}.`);
      onClose();
    },
    onError: (e) => {
      const about =
        e instanceof ApiError && ['email_taken', 'already_invited', 'email_needed'].includes(e.code)
          ? 'email'
          : 'form';
      setErrors({ [about]: errorMessage(e) });
    },
    onSettled: () => refresh(qc),
  });
  const emailNeeded = how === 'mail' || !canSend;
  const submit = () => {
    const errs: typeof errors = {};
    if (!name.trim()) errs.name = 'Add their name.';
    if ((emailNeeded || email.trim()) && !/^\S+@\S+\.\S+$/.test(email.trim()))
      errs.email = 'Enter an email address, like you@example.com.';
    setErrors(errs);
    if (!errs.name && !errs.email) invite.mutate();
  };

  if (made)
    return (
      <Dialog
        open
        onClose={onClose}
        title={`The invitation for ${made.invitation.name}`}
        footer={
          <>
            <span className="flex-1" />
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          </>
        }
      >
        <p className="mb-4 text-body">
          Send them the link in a message. If they have to type something, the code does the same.
          Both are shown only now.
        </p>
        <CodeToPassOn made={made.code} />
        <p className="mt-4 text-caption text-text-muted">
          It works once, until {day(made.code.expiresAt)}. Whoever accepts it first gets the
          account, so send it to them alone.
        </p>
      </Dialog>
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title="Invite someone"
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="invite-form"
            className="btn btn-primary"
            disabled={invite.isPending}
            data-testid="invite-go"
          >
            {invite.isPending && <Spinner className="!h-4 !w-4" label="One moment" />}{' '}
            {how === 'mail' ? 'Send it' : 'Make a link'}
          </button>
        </>
      }
    >
      <form
        id="invite-form"
        className="flex flex-col gap-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <p className="text-body">
          They get a library of their own, with the books that people here share in it. Nobody sees
          each other’s other books or unshared notes, and never each other’s places or cards in
          Carrel.
        </p>
        <div className="field">
          <label htmlFor="invite-name">Name</label>
          <input
            id="invite-name"
            className="input"
            autoComplete="off"
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? 'invite-name-err' : undefined}
            data-autofocus
          />
          {errors.name && (
            <p className="err" id="invite-name-err">
              {errors.name}
            </p>
          )}
        </div>
        {canSend && (
          <Segmented
            label="How it gets to them"
            value={how}
            onChange={setHow}
            options={[
              { value: 'mail', label: 'Email it' },
              { value: 'self', label: 'I’ll pass it on' },
            ]}
          />
        )}
        <div className="field">
          <label htmlFor="invite-email">
            {emailNeeded ? 'Their email address' : 'Their email address, if you know it'}
          </label>
          <input
            id="invite-email"
            className="input"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={!!errors.email}
            aria-describedby="invite-email-note"
          />
          <p
            id="invite-email-note"
            className={errors.email ? 'err' : 'text-caption text-text-muted'}
          >
            {errors.email ??
              (how === 'mail'
                ? 'The invitation goes there, and they sign in with it.'
                : 'They sign in with it.')}
          </p>
        </div>
        {errors.form && (
          <p className="text-caption text-danger" role="alert">
            {errors.form}
          </p>
        )}
      </form>
    </Dialog>
  );
}

function RemoveDialog({ person, onClose }: { person: PersonOnServer | null; onClose: () => void }) {
  const qc = useQueryClient();
  const say = useSnack();
  const remove = useMutation({
    mutationFn: (p: PersonOnServer) => api.removePerson(p.id),
    onSuccess: (_r, p) => {
      say(`${p.name} is removed.`);
      onClose();
    },
    onError: (e) => say(errorMessage(e)),
    onSettled: () => refresh(qc),
  });
  const until = day(new Date(Date.now() + 30 * 86_400_000).toISOString());
  return (
    <Dialog
      open={!!person}
      onClose={onClose}
      title={`Remove ${person?.name ?? ''}?`}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus>
            Keep them
          </button>
          <button
            type="button"
            className="btn btn-danger-outline"
            onClick={() => person && remove.mutate(person)}
            disabled={remove.isPending}
            data-testid="remove-yes"
          >
            Remove
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-body">
        <p>
          They’re signed out and their agents are disconnected now. Waiting imports are cancelled.
          Downloads stay on their devices.
        </p>
        <p>
          You have 30 days to bring them back, until {until}. They’ll need to sign in and connect
          their agents again.
        </p>
        <p>
          After that, their account, private books, places, notes and cards are deleted for good.
          Books they shared stay shared and become yours. Files in source folders and copies in
          backups stay where they are.
        </p>
        {person?.onlyTheirs && (
          <p data-testid="only-theirs">{onlyTheirsLine(person.name, person.onlyTheirs)}</p>
        )}
      </div>
    </Dialog>
  );
}

function TakeBackDialog({
  invitation,
  onClose,
}: {
  invitation: Invitation | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const say = useSnack();
  const take = useMutation({
    mutationFn: (i: Invitation) => api.takeBackInvitation(i.id),
    onSuccess: (_r, i) => say(`The invitation for ${i.name} doesn’t work any more.`),
    onError: (e) => say(errorMessage(e)),
    onSettled: () => {
      onClose();
      return refresh(qc);
    },
  });
  return (
    <Dialog
      open={!!invitation}
      onClose={onClose}
      title={`Take back the invitation for ${invitation?.name ?? ''}?`}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus>
            Keep it
          </button>
          <button
            type="button"
            className="btn btn-danger-outline"
            onClick={() => invitation && take.mutate(invitation)}
            disabled={take.isPending}
            data-testid="take-back-yes"
          >
            Take back
          </button>
        </>
      }
    >
      <p className="text-body">
        Its link and code stop working. You can invite them again whenever you like.
      </p>
    </Dialog>
  );
}

/** A way back in for someone who can't sign in. It says first that they will be told. */
function HelpDialog({
  person: p,
  canSend,
  onClose,
}: {
  person: PersonOnServer;
  canSend: boolean;
  onClose: () => void;
}) {
  const [made, setMade] = useState<OneTimeCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const make = useMutation({
    mutationFn: () => api.signInLinkFor(p.id),
    onSuccess: setMade,
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Help ${p.name} sign in`}
      footer={
        <>
          <span className="flex-1" />
          {made ? (
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          ) : (
            <>
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => make.mutate()}
                disabled={make.isPending}
                data-testid="help-go"
                data-autofocus
              >
                Make a link
              </button>
            </>
          )}
        </>
      }
    >
      {made ? (
        <>
          <p className="mb-4 text-body">
            Send {p.name} the link, or the code to type under “Use a one-time code”. Both are shown
            only now.
          </p>
          <CodeToPassOn made={made} />
          <p className="mt-4 text-caption text-text-muted">
            It works once, for a day. It opens their library, so send it to them alone.
          </p>
        </>
      ) : (
        <div className="flex flex-col gap-3 text-body">
          <p>
            This makes a link that signs in to {p.name}’s account once. With it they can choose a
            new password too.
          </p>
          <p>
            Carrel tells them that you made it: on every device where they are signed in
            {canSend && p.emailConfirmed ? ', and by email' : ''}.
          </p>
          {error && (
            <p className="text-caption text-danger" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** For the dialog that turns passwords off: who couldn't sign in any more. */
export function leftOut(people: PersonOnServer[] | undefined): PersonOnServer[] {
  return (people ?? []).filter((p) => !p.removedAt && !p.emailConfirmed);
}
export const namesOf = (people: PersonOnServer[]) =>
  new Intl.ListFormat('en').format(people.map((p) => p.name));
