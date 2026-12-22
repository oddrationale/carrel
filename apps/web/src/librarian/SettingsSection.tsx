import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Brain, Check, ChevronRight, Cpu, KeyRound, Search, Sparkles, UserPen } from 'lucide-react';
import {
  modelPrice,
  type LibrarianModel,
  type PatchSettingsRequest,
  type Settings,
} from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { Dialog } from '../components/Dialog';
import { Markdown } from '../components/Markdown';
import { useSnack } from '../components/Snackbar';
import { Spinner, Switch } from '../components/ui';

const usd = (n: number) => (n > 0 && n < 0.01 ? 'less than $0.01' : `$${n.toFixed(2)}`);

type Open = null | 'key' | 'model' | 'name' | 'memory';

/** Settings, Librarian: off until the owner adds a key and turns it on. */
export function LibrarianSection({ settings }: { settings: Settings }) {
  const lib = settings.librarian;
  const [open, setOpen] = useState<Open>(null);
  const qc = useQueryClient();
  const say = useSnack();
  const patch = useMutation({
    mutationFn: (p: PatchSettingsRequest) => api.updateSettings(p),
    onSuccess: (s) => qc.setQueryData(qk.settings, s),
    onError: (e) => say(errorMessage(e)),
  });
  const models = useQuery({
    queryKey: qk.models,
    queryFn: api.librarianModels,
    staleTime: 3600_000,
    enabled: !!lib?.keySet,
  });
  if (!lib?.available) return null;
  const model = models.data?.items.find((m) => m.id === lib.model);
  const close = () => setOpen(null);

  return (
    <section aria-label="Librarian" data-testid="librarian-settings">
      <h2 className="group-label">Librarian</h2>
      <div className="card divide-y divide-border overflow-hidden">
        <div className="flex min-h-[72px] items-center gap-4 px-4 py-3">
          <span className="flex w-6 flex-none justify-center text-text-muted">
            <Sparkles size={22} strokeWidth={1.75} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-body">Librarian</p>
            <p className="text-caption text-text-muted" id="librarian-about">
              Ask about your books, make flashcards and notes. Uses a model from OpenRouter with
              your own key: passages it reads are sent there, and you pay them for what it uses.
            </p>
          </div>
          <Switch
            label="Librarian"
            describedBy="librarian-about"
            checked={lib.on}
            disabled={patch.isPending}
            onChange={(on) =>
              on && !lib.keySet ? setOpen('key') : patch.mutate({ librarianOn: on })
            }
          />
        </div>
        {(lib.on || lib.keySet) && (
          <>
            <Row
              icon={<KeyRound size={22} strokeWidth={1.75} />}
              title="OpenRouter key"
              sub={`${lib.keyHint ?? ''}${lib.keyFromEnv ? ' · set on the server' : ''} · ${usd(lib.monthUsd)} this month`}
              {...(lib.keyFromEnv ? {} : { onClick: () => setOpen('key') })}
            />
            <Row
              icon={<Cpu size={22} strokeWidth={1.75} />}
              title="Model"
              sub={model?.name ?? lib.model}
              onClick={() => setOpen('model')}
            />
          </>
        )}
        {lib.on && (
          <>
            <Row
              icon={<UserPen size={22} strokeWidth={1.75} />}
              title="Librarian’s name"
              sub={settings.librarianName}
              onClick={() => setOpen('name')}
            />
            <Row
              icon={<Brain size={22} strokeWidth={1.75} />}
              title="Memory"
              sub="What it keeps about you between chats"
              onClick={() => setOpen('memory')}
            />
          </>
        )}
      </div>
      <KeyDialog open={open === 'key'} onClose={close} settings={settings} />
      <ModelDialog
        open={open === 'model'}
        onClose={close}
        current={lib.model}
        models={models.data?.items}
        error={models.error}
        onPick={(id) => (close(), patch.mutate({ librarianModel: id }))}
      />
      <NameDialog
        key={settings.librarianName}
        open={open === 'name'}
        onClose={close}
        current={settings.librarianName}
        onSave={(librarianName) => (close(), patch.mutate({ librarianName }))}
      />
      <MemoryDialog open={open === 'memory'} onClose={close} />
    </section>
  );
}

function Row({
  icon,
  title,
  sub,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  sub: string;
  onClick?: () => void;
}) {
  const inside = (
    <>
      <span className="flex w-6 flex-none justify-center text-text-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-body">{title}</span>
        <span className="block truncate text-caption text-text-muted">{sub}</span>
      </span>
      {onClick && <ChevronRight size={20} className="text-text-muted" />}
    </>
  );
  const cls = 'flex min-h-[72px] w-full items-center gap-4 px-4 py-3 text-left';
  return onClick ? (
    <button type="button" className={`${cls} hover:bg-surface-2`} onClick={onClick}>
      {inside}
    </button>
  ) : (
    <div className={cls}>{inside}</div>
  );
}

function KeyDialog({
  open,
  onClose,
  settings,
}: {
  open: boolean;
  onClose: () => void;
  settings: Settings;
}) {
  const lib = settings.librarian!;
  const [key, setKey] = useState('');
  const qc = useQueryClient();
  const say = useSnack();
  const save = useMutation({
    mutationFn: async () => {
      await api.saveLibrarianKey(key.trim());
      // The first key turns it on; that is why they are adding one.
      return api.updateSettings(lib.keySet ? {} : { librarianOn: true });
    },
    onSuccess: (s) => {
      qc.setQueryData(qk.settings, s);
      setKey('');
      onClose();
      say(lib.keySet ? 'Key saved' : `${s.librarianName} is on`);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteLibrarianKey(),
    onSuccess: async () => {
      onClose();
      await qc.invalidateQueries({ queryKey: qk.settings });
      say('Key removed. The librarian is off.');
    },
    onError: (e) => say(errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="OpenRouter key"
      footer={
        <>
          {lib.keySet && (
            <button
              type="button"
              className="btn btn-text btn-danger mr-auto"
              onClick={() => remove.mutate()}
              disabled={remove.isPending}
            >
              Remove
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="librarian-key"
            className="btn btn-primary"
            disabled={key.trim().length < 8 || save.isPending}
          >
            {save.isPending ? 'Checking…' : lib.keySet ? 'Save' : 'Save and turn on'}
          </button>
        </>
      }
    >
      <form
        id="librarian-key"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="text-body text-text-muted">
          Make a key at{' '}
          <a
            href="https://openrouter.ai/settings/keys"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline"
          >
            openrouter.ai
          </a>
          , and give it a credit limit there to cap what it can spend. Your server keeps it
          encrypted.
        </p>
        <div className="field">
          <label htmlFor="or-key">Key</label>
          <input
            id="or-key"
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="sk-or-…"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            aria-invalid={save.isError}
            data-autofocus
          />
          {save.isError && <p className="err">{errorMessage(save.error)}</p>}
        </div>
      </form>
    </Dialog>
  );
}

function ModelDialog({
  open,
  onClose,
  current,
  models,
  error,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  current: string;
  models: LibrarianModel[] | undefined;
  error: unknown;
  onPick: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (models ?? []).filter((m) =>
    words.every((w) => `${m.name} ${m.id}`.toLowerCase().includes(w)),
  );
  // Hundreds of models: the suggested ones, the one in use, and the rest by searching.
  const shown = words.length
    ? found.slice(0, 40)
    : found.filter((m) => m.suggested || m.id === current);
  return (
    <Dialog open={open} onClose={onClose} title="Model" closeButton>
      <div className="flex flex-col gap-3 pb-4">
        <div className="searchfield">
          <Search size={20} aria-hidden />
          <input
            type="search"
            aria-label="Search models"
            placeholder="Search all models"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {error ? (
          <p className="text-caption text-text-muted">{errorMessage(error)}</p>
        ) : !models ? (
          <div className="flex justify-center py-6 text-text-muted">
            <Spinner />
          </div>
        ) : (
          <ul className="-mx-3">
            {shown.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  className="row !px-3"
                  aria-pressed={m.id === current}
                  onClick={() => onPick(m.id)}
                >
                  <span className="grow">
                    <span className="text-body">{m.name}</span>
                    <span className="text-caption text-text-muted">
                      {m.suggested && `${m.suggested}. `}
                      {modelPrice(m)}
                    </span>
                  </span>
                  {m.id === current && <Check size={20} className="flex-none text-primary" />}
                </button>
              </li>
            ))}
            {!shown.length && (
              <li className="px-3 py-4 text-caption text-text-muted">No models match.</li>
            )}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

function NameDialog({
  open,
  onClose,
  current,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  current: string;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(current);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Librarian’s name"
      footer={
        <>
          {current !== 'Carrel' && (
            <button type="button" className="btn btn-text mr-auto" onClick={() => onSave('Carrel')}>
              Use “Carrel”
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="librarian-name"
            className="btn btn-primary"
            disabled={!name.trim()}
          >
            Save
          </button>
        </>
      }
    >
      <form
        id="librarian-name"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) onSave(name.trim());
        }}
      >
        <input
          className="input"
          aria-label="Librarian’s name"
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
          data-autofocus
        />
      </form>
    </Dialog>
  );
}

function MemoryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const memory = useQuery({
    queryKey: qk.memory,
    queryFn: api.librarianMemory,
    enabled: open,
    staleTime: 0,
  });
  const qc = useQueryClient();
  const say = useSnack();
  const clear = useMutation({
    mutationFn: () => api.clearLibrarianMemory(),
    onSuccess: () => {
      qc.setQueryData(qk.memory, { text: '' });
      say('Memory cleared');
    },
    onError: (e) => say(errorMessage(e)),
  });
  const text = memory.data?.text.trim();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Memory"
      footer={
        <>
          {text && (
            <button
              type="button"
              className="btn btn-text btn-danger mr-auto"
              onClick={() => clear.mutate()}
              disabled={clear.isPending}
            >
              Clear
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      {memory.isPending ? (
        <Spinner />
      ) : memory.isError ? (
        <p className="text-body text-text-muted">{errorMessage(memory.error)}</p>
      ) : text ? (
        <Markdown text={text} />
      ) : (
        <p className="text-body text-text-muted">
          Nothing yet. Tell it in a chat what to remember, such as how you like your flashcards.
        </p>
      )}
    </Dialog>
  );
}
