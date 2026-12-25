import type { Card } from '@carrel/client';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useSession } from '@/session/SessionProvider';

import { Button } from './Button';
import { ListRow } from './ListRow';
import { Sheet } from './Sheet';
import { SwitchVisual } from './Switch';
import { Text } from './Text';
import { TextField } from './TextField';

/**
 * Card editor sheet (prototype 12-edit-card): Question, Answer, Suspended switch; footer
 * "Delete" (red text, left) … Cancel, Save. Inline field errors. `card` null = new card.
 */
export function CardEditor({
  visible,
  card,
  bookId,
  onClose,
  onSaved,
  onDelete,
}: {
  visible: boolean;
  card: Card | null;
  bookId: string;
  onClose: () => void;
  onSaved: (card: Card, created: boolean, suspendedChanged: boolean) => void;
  onDelete?: (card: Card) => void;
}) {
  const { client } = useSession();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [suspended, setSuspended] = useState(false);
  const [errors, setErrors] = useState<{ question?: string; answer?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setQuestion(card?.question ?? '');
    setAnswer(card?.answer ?? '');
    setSuspended(card?.suspended ?? false);
    setErrors({});
  }, [visible, card]);

  const save = async () => {
    const e: typeof errors = {};
    if (!question.trim()) e.question = 'Enter a question.';
    if (!answer.trim()) e.answer = 'Enter an answer.';
    setErrors(e);
    if (e.question || e.answer) return;
    setBusy(true);
    try {
      if (card) {
        const next = await client.updateCard(card.id, {
          question: question.trim(),
          answer: answer.trim(),
          suspended,
        });
        onSaved(next, false, next.suspended !== card.suspended);
      } else {
        let next = await client.createCard({
          bookId,
          question: question.trim(),
          answer: answer.trim(),
        });
        if (suspended) next = await client.updateCard(next.id, { suspended: true });
        onSaved(next, true, false);
      }
    } catch (err) {
      setErrors({
        form: err instanceof Error ? err.message : 'Can’t save the card. Try again.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={card ? 'Edit card' : 'New card'}
      closeButton={false}
      footer={
        <View className="flex-1 flex-row items-center gap-3">
          {card && onDelete ? (
            <Button variant="danger" label="Delete" onPress={() => onDelete(card)} />
          ) : null}
          <View className="flex-1" />
          <Button label="Cancel" onPress={onClose} />
          <Button label="Save" variant="primary" loading={busy} onPress={save} />
        </View>
      }
    >
      <View className="gap-4 px-6">
        <TextField
          label="Question"
          value={question}
          onChangeText={(t) => {
            setQuestion(t);
            if (errors.question) setErrors((x) => ({ ...x, question: undefined }));
          }}
          error={errors.question}
          multiline
          style={{ minHeight: 56, textAlignVertical: 'top', paddingTop: 14, paddingBottom: 14 }}
        />
        <TextField
          label="Answer"
          value={answer}
          onChangeText={(t) => {
            setAnswer(t);
            if (errors.answer) setErrors((x) => ({ ...x, answer: undefined }));
          }}
          error={errors.answer}
          multiline
          style={{ minHeight: 56, textAlignVertical: 'top', paddingTop: 14, paddingBottom: 14 }}
        />
      </View>
      <View className="pt-2">
        <ListRow
          inset={24}
          title="Suspended"
          caption="Skip this card in reviews."
          trailing={<SwitchVisual on={suspended} />}
          accessibilityRole="switch"
          accessibilityState={{ checked: suspended }}
          onPress={() => setSuspended((s) => !s)}
        />
      </View>
      {errors.form ? (
        <Text tone="danger" className="px-6">
          {errors.form}
        </Text>
      ) : null}
    </Sheet>
  );
}
