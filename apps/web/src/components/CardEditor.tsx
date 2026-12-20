import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';
import type { Card } from '@carrel/shared';
import { api, errorMessage, invalidateStudy, qk, queryClient } from '../lib/api';
import { Dialog } from './Dialog';
import { Switch } from './ui';
import { useSnack } from './Snackbar';

/**
 * Card editor (prototype "Edit card" sheet): Question, Answer, Suspended switch; footer Delete (danger
 * text, left) … Cancel, Save; inline field errors. With no `card` it adds a new card to `bookId`'s deck.
 */
export function CardEditor({
  open,
  onClose,
  card,
  bookId,
  onSaved,
  onDeleted,
}: {
  open: boolean;
  onClose: () => void;
  card?: Card | null;
  bookId: string;
  onSaved?: (c: Card) => void;
  onDeleted?: (c: Card) => void;
}) {
  const [q, setQ] = useState('');
  const [a, setA] = useState('');
  const [suspended, setSuspended] = useState(false);
  const [errors, setErrors] = useState<{ q?: string; a?: string; form?: string }>({});
  const say = useSnack();

  useEffect(() => {
    if (open) {
      setQ(card?.question ?? '');
      setA(card?.answer ?? '');
      setSuspended(card?.suspended ?? false);
      setErrors({});
    }
  }, [open, card]);

  const refresh = () => {
    void invalidateStudy();
    void queryClient.invalidateQueries({ queryKey: qk.book(bookId) });
  };

  const save = useMutation({
    mutationFn: async () => {
      if (card) {
        return api.updateCard(card.id, { question: q.trim(), answer: a.trim(), suspended });
      }
      const c = await api.createCard({ bookId, question: q.trim(), answer: a.trim() });
      return suspended ? api.updateCard(c.id, { suspended: true }) : c;
    },
    onSuccess: (c) => {
      refresh();
      onClose();
      onSaved?.(c);
      if (!card) say('Card added to the deck.');
      else if (card.suspended !== c.suspended) {
        const old = card;
        say(c.suspended ? 'Card suspended.' : 'Card back in reviews.', 'Undo', async () => {
          await api.updateCard(old.id, {
            question: old.question,
            answer: old.answer,
            suspended: old.suspended,
          });
          refresh();
        });
      } else say('Card saved.');
    },
    onError: (e) => setErrors({ form: errorMessage(e) }),
  });

  const del = useMutation({
    mutationFn: () => api.deleteCard(card!.id),
    onSuccess: () => {
      const old = card!;
      refresh();
      onClose();
      onDeleted?.(old);
      say('Card deleted.', 'Undo', async () => {
        const c = await api.createCard({
          bookId,
          question: old.question,
          answer: old.answer,
          source: old.source,
        });
        if (old.suspended) await api.updateCard(c.id, { suspended: true });
        refresh();
      });
    },
    onError: (e) => setErrors({ form: errorMessage(e) }),
  });

  const submit = () => {
    const errs: typeof errors = {};
    if (!q.trim()) errs.q = 'Add a question.';
    if (!a.trim()) errs.a = 'Add an answer.';
    setErrors(errs);
    if (!errs.q && !errs.a) save.mutate();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={card ? 'Edit card' : 'New card'}
      width={560}
      footer={
        <>
          {card && (
            <button
              type="button"
              className="btn btn-text btn-danger -ml-3"
              onClick={() => del.mutate()}
              disabled={del.isPending}
            >
              Delete
            </button>
          )}
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="card-form"
            className="btn btn-primary"
            disabled={save.isPending}
            data-testid="card-save"
          >
            Save
          </button>
        </>
      }
    >
      <form
        id="card-form"
        className="flex flex-col gap-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
      >
        <div className="field">
          <label htmlFor="card-q">Question</label>
          <textarea
            id="card-q"
            className="textarea"
            rows={3}
            value={q}
            onChange={(e) => (
              setQ(e.target.value),
              errors.q && setErrors((x) => ({ ...x, q: undefined }))
            )}
            aria-invalid={!!errors.q}
            aria-describedby={errors.q ? 'card-q-err' : undefined}
            data-testid="card-question"
          />
          {errors.q && (
            <p className="err" id="card-q-err">
              <CircleAlert size={16} /> {errors.q}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="card-a">Answer</label>
          <textarea
            id="card-a"
            className="textarea"
            rows={3}
            value={a}
            onChange={(e) => (
              setA(e.target.value),
              errors.a && setErrors((x) => ({ ...x, a: undefined }))
            )}
            aria-invalid={!!errors.a}
            aria-describedby={errors.a ? 'card-a-err' : undefined}
            data-testid="card-answer"
          />
          {errors.a && (
            <p className="err" id="card-a-err">
              <CircleAlert size={16} /> {errors.a}
            </p>
          )}
        </div>
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-body" id="susp-label">
              Suspended
            </p>
            <p className="text-caption text-text-muted" id="susp-hint">
              Skip this card in reviews.
            </p>
          </div>
          <Switch
            checked={suspended}
            onChange={setSuspended}
            label="Suspended"
            describedBy="susp-hint"
          />
        </div>
        {errors.form && (
          <p className="err">
            <CircleAlert size={16} /> {errors.form}
          </p>
        )}
      </form>
    </Dialog>
  );
}
