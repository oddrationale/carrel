import { useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { isLastShared, LAST_SHARED_LEAVES } from '@carrel/client';
import {
  canChangeEdition,
  CHOOSE_FILE,
  EDITION_SHARING,
  editionAddedLine,
  editionSeenBy,
  editionSharing,
  fileDetails,
  fileGroups,
  fileLabel,
  fileLine,
  fileMoves,
  olderAudio,
  openable,
  separateWords,
  type BookDetail,
  type Edition,
  type EditionSharing,
  type FileMove,
} from '@carrel/shared';
import {
  BookOpen,
  Download,
  Ellipsis,
  FolderInput,
  Headphones,
  Layers,
  Plus,
  RefreshCw,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { audio } from '../audio/engine';
import { api, errorMessage, qk } from '../lib/api';
import { bytes } from '../lib/format';
import { howSure, useHowSure } from '../lib/how-sure';
import { Dialog } from './Dialog';
import { removalError, RemoveEditionDialog } from './RemoveEditionDialog';
import { useSnack } from './Snackbar';
import { WhoSees } from './WhoSees';
import { SHARING_ICON } from './WhoSeesDialog';

/** Reads or plays one of a book's files. */
export function useOpenFile(book: BookDetail) {
  const navigate = useNavigate();
  const say = useSnack();
  return async ({ id: editionId, kind }: Edition) => {
    if (kind === 'ebook') return navigate({ to: '/read/$editionId', params: { editionId } });
    try {
      if (audio.getSnapshot().editionId === editionId) audio.play();
      else await audio.load(editionId, { autoplay: true, book });
      await navigate({ to: '/listen/$editionId', params: { editionId } });
    } catch (e) {
      say(errorMessage(e, 'Can’t load the audiobook.'));
    }
  };
}

type Step = 'actions' | 'move' | 'new' | 'older' | 'delete';

/**
 * All of a book's files: which one Read and Listen open, and behind each file's ⋯ all that can be done with it, one
 * dialog after the other. Whatever is done closes them.
 */
export function BookFiles({
  book,
  opens,
  file,
  onSharing,
  onLastShared,
  onClose,
}: {
  book: BookDetail;
  /** What Read and Listen open now */
  opens: (string | undefined)[];
  /** Begin with this one's actions. */
  file?: string;
  onSharing: (e: Edition, what: EditionSharing) => void;
  /** It is the only file others can open in the book, and `note` says what can be done instead. */
  onLastShared: (note: string) => void;
  onClose: () => void;
}) {
  const [at, setAt] = useState<{ id: string; step: Step } | null>(
    file ? { id: file, step: 'actions' } : null,
  );
  const qc = useQueryClient();
  const say = useSnack();
  const navigate = useNavigate();
  const open = useOpenFile(book);
  const sure = useHowSure()(book.id, [book]) === 'now';
  const refresh = () => qc.invalidateQueries({ queryKey: ['library'] });

  const choose = useMutation({
    mutationFn: (id: string) => api.updateEdition(id, { preferred: true }),
    // (Until the page has the new answer, the choice is shown as made.)
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.book(book.id) }),
  });
  /** Does it, and says what it answers. (Closed first: a snackbar isn't drawn over a dialog.) */
  const act = useMutation({
    mutationFn: (job: () => Promise<Parameters<typeof say>>) => job(),
    onSuccess: (done) => (onClose(), say(...done)),
    onError: (e) => {
      onClose();
      if (isLastShared(e)) onLastShared(LAST_SHARED_LEAVES);
      else say(errorMessage(e));
    },
    onSettled: () => void refresh(),
  });
  const remove = useMutation({
    mutationFn: ({ e, mark }: { e: Edition; mark: string }) => api.removeEdition(e.id, mark),
    onSuccess: (_r, { e }) => {
      if (audio.getSnapshot().editionId === e.id) audio.close();
      onClose();
      void refresh();
      say(`Deleted ${fileLabel(e, book.editions)}.`);
    },
    // It's something else by now: the question is asked again as things are.
    onError: () => void qc.invalidateQueries({ queryKey: ['preview'] }),
  });

  const e = at && book.editions.find((x) => x.id === at.id);
  if (!at || !e) {
    const groups = fileGroups(book.editions);
    const chosen = choose.isPending ? choose.variables : undefined;
    return (
      <Dialog open title="Files" onClose={onClose} closeButton>
        {groups.some((g) => g.choice) && <p className="text-body text-text-muted">{CHOOSE_FILE}</p>}
        {choose.isError && (
          <p className="mt-2 text-body text-danger" role="alert">
            {errorMessage(choose.error)}
          </p>
        )}
        {groups.map((g) => (
          <div
            key={g.title}
            role={g.choice ? 'radiogroup' : 'group'}
            aria-label={g.title}
            className="-mx-6"
          >
            <p className="group-label !px-6 !pt-4 !pb-1" aria-hidden>
              {g.title}
            </p>
            {g.files.map((f) => {
              const name = fileLabel(f, book.editions);
              // (That someone hid it is only said when it is sure how it is now.)
              const added = sure
                ? editionAddedLine(book, f)
                : f.addedBy
                  ? `Added by ${f.addedBy.name}`
                  : f.yours && 'Added by you';
              const Row = g.choice && openable(f) ? 'label' : 'div';
              const on = g.files.some((x) => x.id === chosen)
                ? f.id === chosen
                : opens.includes(f.id);
              return (
                <div key={f.id} className="flex items-center pr-3 pl-6" data-testid="edition-row">
                  <Row
                    className={`flex min-h-14 min-w-0 flex-1 items-start gap-3 py-2 ${Row === 'label' ? 'cursor-pointer' : ''}`}
                  >
                    {Row === 'label' && (
                      <input
                        type="radio"
                        name={g.title}
                        className="mt-1.5 flex-none"
                        checked={on}
                        onChange={() => choose.mutate(f.id)}
                      />
                    )}
                    <span className="min-w-0 flex-1 text-caption text-text-muted">
                      <span className="block text-body break-words text-text">{name}</span>
                      <span className="block">{fileLine(book, f)}</span>
                      {added && (
                        <span className="block" data-testid="edition-sharing">
                          {added}
                        </span>
                      )}
                      <WhoSees book={book} seen={editionSeenBy(book, f)} />
                    </span>
                  </Row>
                  <button
                    type="button"
                    className="iconbtn"
                    aria-label={`More for ${name}`}
                    onClick={() => setAt({ id: f.id, step: 'actions' })}
                  >
                    <Ellipsis size={22} />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </Dialog>
    );
  }

  const name = fileLabel(e, book.editions);
  const go = (step: Step) => setAt({ id: e.id, step });

  if (at.step === 'delete')
    return (
      <RemoveEditionDialog
        editionId={e.id}
        title={`Delete this ${e.kind}?`}
        busy={remove.isPending}
        problem={remove.error ? removalError(remove.error) : undefined}
        onRemove={(mark) => remove.mutate({ e, mark })}
        onStopSharing={() => {
          onClose();
          onLastShared(
            'This is the only file others can open in this book. To delete it, stop sharing the book first.',
          );
        }}
        onClose={onClose}
      />
    );

  if (at.step === 'new') {
    const words = separateWords(book, e);
    // What came with a shared book, or was shared on one
    const seenByOthers = e.yours ? !!e.shared : !!book.shared && !(e.hidden && !e.addedBy);
    return (
      <Ask
        {...words}
        busy={act.isPending}
        onClose={onClose}
        onYes={() =>
          act.mutate(async () => {
            const { id: bookId, title } = await howSure.change([book.id], () =>
              api.separateEdition(e.id),
            );
            if (audio.getSnapshot().editionId === e.id) audio.close();
            return [
              `Moved to the new book “${title}”.${seenByOthers ? ' Only you can see it.' : ''}`,
              'Open',
              () => void navigate({ to: '/books/$bookId', params: { bookId } }),
            ];
          })
        }
      />
    );
  }

  const older = olderAudio(e);
  if (at.step === 'older' && older)
    return (
      <Ask
        title={older.title}
        text={[older.text]}
        button="Delete"
        danger
        busy={act.isPending}
        onClose={onClose}
        onYes={() =>
          act.mutate(async () => {
            await api.removeReplacedAudio(e.id);
            return [older.done];
          })
        }
      />
    );

  if (at.step === 'move') {
    const move = ({ to, label }: FileMove) =>
      to === 'new'
        ? go('new')
        : act.mutate(async () => {
            await api.updateEdition(e.id, {
              extent: to === 'book' ? 'full' : 'companion',
              ...(e.preferred ? { preferred: false } : {}),
            });
            return [`Moved ${name} to ${label}.`];
          });
    return (
      <Dialog key="move" open title={`Move “${name}”`} onClose={onClose} closeButton>
        <div className="-mx-6">
          {fileMoves(book, e).map((m) => (
            <Action
              key={m.to}
              icon={{ study: Layers, book: BookOpen, new: Plus }[m.to]}
              hint={m.hint}
              disabled={act.isPending || (m.to === 'new' && !sure)}
              onClick={() => move(m)}
            >
              {m.label}
            </Action>
          ))}
        </div>
      </Dialog>
    );
  }

  const sharing = editionSharing(book, e);
  const moves = fileMoves(book, e);
  const segments = new Map(e.segments?.map((s) => [s.fileId, s]));
  return (
    <Dialog key="actions" open title={name} onClose={onClose} closeButton>
      <p className="text-caption break-words text-text-muted">{fileDetails(book, e)}</p>
      <WhoSees book={book} seen={editionSeenBy(book, e)} />
      <div className="-mx-6 mt-2">
        {openable(e) && !opens.includes(e.id) && (
          <Action
            icon={e.kind === 'ebook' ? BookOpen : Headphones}
            onClick={() => (onClose(), void open(e))}
          >
            {e.kind === 'ebook' ? 'Read' : 'Listen'}
          </Action>
        )}
        {e.files.length === 1 && (
          <a
            className="row !rounded-none !px-6 text-body"
            href={e.files[0].url}
            download={e.files[0].name}
          >
            <Download size={22} strokeWidth={1.75} /> Download
          </a>
        )}
        {sharing && (
          <Action
            icon={SHARING_ICON[sharing]}
            disabled={!sure}
            onClick={() => (onClose(), onSharing(e, sharing))}
            testId="change-who-sees"
          >
            {EDITION_SHARING[sharing].label}
          </Action>
        )}
        {moves.length > 0 && (
          <Action icon={FolderInput} onClick={() => go('move')}>
            Move…
          </Action>
        )}
        {e.preferred && (
          <Action
            icon={RefreshCw}
            disabled={act.isPending}
            onClick={() =>
              act.mutate(async () => {
                await api.updateEdition(e.id, { preferred: false });
                return ['Default removed.'];
              })
            }
          >
            Remove default
          </Action>
        )}
        {canChangeEdition(book, e) && older && (
          <Action icon={Trash2} onClick={() => go('older')}>
            {older.label}
          </Action>
        )}
        {/* (Whoever may move a file may delete it.) */}
        {moves.length > 0 && (
          <Action icon={Trash2} danger onClick={() => go('delete')}>
            Delete…
          </Action>
        )}
        {e.files.length > 1 && (
          <ul aria-label="Download">
            <li className="group-label !px-6 !pt-4 !pb-1" aria-hidden>
              Download
            </li>
            {e.files.map((f) => {
              const part = segments.get(f.id);
              return (
                <li key={f.id}>
                  <a className="row !rounded-none !px-6" href={f.url} download={f.name}>
                    <span className="grow truncate text-body">
                      {[part?.title ?? f.name, part?.provenance?.voiceName]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    <span className="trail">
                      {bytes(f.sizeBytes)} <Download size={18} />
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

function Action({
  icon: Icon,
  hint,
  danger,
  disabled,
  testId,
  onClick,
  children,
}: {
  icon: LucideIcon;
  /** What it says of the file, when the label isn't plain */
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  testId?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`row !rounded-none !px-6 text-body disabled:opacity-45 ${danger ? 'text-danger' : ''}`}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
    >
      <Icon size={22} strokeWidth={1.75} className="flex-none" />
      <span className="grow">
        {children}
        {hint && <span className="text-caption text-text-muted">{hint}</span>}
      </span>
    </button>
  );
}

function Ask({
  title,
  text,
  button,
  danger,
  busy,
  onYes,
  onClose,
}: {
  title: string;
  text: string[];
  button: string;
  danger?: boolean;
  busy: boolean;
  onYes: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      title={title}
      onClose={onClose}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose} data-autofocus>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger-outline' : 'btn-primary'}`}
            onClick={onYes}
            disabled={busy}
          >
            {button}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {text.map((paragraph) => (
          <p key={paragraph} className="text-body">
            {paragraph}
          </p>
        ))}
      </div>
    </Dialog>
  );
}
