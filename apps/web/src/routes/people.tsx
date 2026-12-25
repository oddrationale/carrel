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
    onSuccess: (_r, p) => say(`Restored ${p.name}.`),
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
        <h2 id="here-h" className="sr-only">
          On this server
        </h2>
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
                    {[i.mailed ? `Sent to ${i.email}` : i.email, `Expires ${day(i.expiresAt)}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-text !text-danger"
                  onClick={() => setTakingBack(i)}
                  aria-label={`Delete invitation for ${i.name}`}
                >
                  Delete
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
                      ? `Their data will be permanently deleted on ${day(p.keptUntil!)}.`
                      : 'Their data is being permanently deleted.'}
                  </p>
                </div>
                {new Date(p.keptUntil!) > new Date() && (
                  <button
                    type="button"
                    className="btn btn-sm flex-none"
                    onClick={() => back.mutate(p)}
                    disabled={back.isPending}
                    aria-label={`Restore ${p.name}`}
                  >
                    <Undo2 size={18} /> Restore
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {inviting && <InviteDialog canSend={canSend} onClose={() => setInviting(false)} />}
      <RemoveDialog person={removing} onClose={() => setRemoving(null)} />
      {helping && <HelpDialog person={helping} onClose={() => setHelping(null)} />}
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
          {you && <span className="text-text-muted"> (you, admin)</span>}
        </p>
        <p className="truncate text-caption text-text-muted">{p.email}</p>
        <p className="text-caption text-text-muted">
          {p.lastSeenAt ? `Last active ${ago(p.lastSeenAt)}` : 'Not signed in'} ·{' '}
          {bytes(p.sizeBytes)}
        </p>
        {!you && canSend && !p.emailConfirmed && (
          <p className="flex items-start gap-1.5 text-caption text-warning">
            <CircleAlert size={15} className="mt-0.5 flex-none" /> Email not confirmed. They can’t
            sign in by email.
          </p>
        )}
      </div>
      {!you && (
        <MenuButton label={`Options for ${p.name}`} icon={<Ellipsis size={22} />}>
          {(close) => (
            <>
              <button role="menuitem" type="button" onClick={() => (close(), onHelp())}>
                <KeyRound size={20} strokeWidth={1.75} /> Create sign-in link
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
      say(`Invitation sent to ${invitation.email}.`);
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
    if (!name.trim()) errs.name = 'Enter a name.';
    if ((emailNeeded || email.trim()) && !/^\S+@\S+\.\S+$/.test(email.trim()))
      errs.email = 'Enter a valid email address.';
    setErrors(errs);
    if (!errs.name && !errs.email) invite.mutate();
  };

  if (made)
    return (
      <Dialog
        open
        onClose={onClose}
        title={`Invitation for ${made.invitation.name}`}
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
          Send {made.invitation.name} the link or the code. You can’t see them again.
        </p>
        <CodeToPassOn made={made.code} />
        <p className="mt-4 text-caption text-text-muted">
          Works once, until {day(made.code.expiresAt)}. Don’t share it with anyone else.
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
            {invite.isPending && <Spinner className="!h-4 !w-4" label="Sending" />}{' '}
            {how === 'mail' ? 'Send' : 'Create link'}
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
          They get their own library and can open the shared books. They can’t see your other books
          or notes.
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
            label="Send invitation by"
            value={how}
            onChange={setHow}
            options={[
              { value: 'mail', label: 'Email' },
              { value: 'self', label: 'Link' },
            ]}
          />
        )}
        <div className="field">
          <label htmlFor="invite-email">
            {emailNeeded ? 'Email address' : 'Email address (optional)'}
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
            {errors.email ?? 'They use this address to sign in.'}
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
      say(`Removed ${p.name}.`);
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
            Cancel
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
          They will be signed out and their agents disconnected. You can restore them until {until}.
        </p>
        <p>
          After that, their account, private books, places, notes and cards are permanently deleted.
          Their shared books become yours. Copies in backups and watched folders stay.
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
    onSuccess: (_r, i) => say(`Deleted the invitation for ${i.name}.`),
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
      title={`Delete invitation for ${invitation?.name ?? ''}?`}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger-outline"
            onClick={() => invitation && take.mutate(invitation)}
            disabled={take.isPending}
            data-testid="take-back-yes"
          >
            Delete
          </button>
        </>
      }
    >
      <p className="text-body">The link and code will stop working.</p>
    </Dialog>
  );
}

/** A way back in for someone who can't sign in. It says first that they will be told. */
function HelpDialog({ person: p, onClose }: { person: PersonOnServer; onClose: () => void }) {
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
      title={`Create sign-in link for ${p.name}?`}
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
                Create link
              </button>
            </>
          )}
        </>
      }
    >
      {made ? (
        <>
          <p className="mb-4 text-body">
            Send {p.name} the link or the code. You can’t see them again.
          </p>
          <CodeToPassOn made={made} />
          <p className="mt-4 text-caption text-text-muted">
            Works once, for 24 hours. Don’t share it with anyone else.
          </p>
        </>
      ) : (
        <div className="flex flex-col gap-3 text-body">
          <p>
            Anyone with this link can sign in as {p.name} once and set a new password. Carrel tells{' '}
            {p.name} about it.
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
