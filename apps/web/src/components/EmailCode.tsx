import { useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { loadPending, savePending, type PendingEmail, type PendingFor } from '../lib/pending-email';

/** The code that was asked for, if any: it's still there after a reload. */
export function usePendingEmail(what: PendingFor) {
  const [pending, set] = useState(() => loadPending(what));
  return [
    pending,
    (p: PendingEmail | null) => {
      savePending(what, p);
      set(p);
    },
  ] as const;
}

/** Where the 6 digits from an email go. Phones offer to fill them in. */
export function EmailCodeField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (v: string) => void;
  error?: string | null | undefined;
}) {
  return (
    <div className="field">
      <label htmlFor="email-code">6-digit code</label>
      <input
        id="email-code"
        className="input font-mono"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        autoCorrect="off"
        spellCheck={false}
        maxLength={20}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        aria-describedby={error ? 'email-code-err' : undefined}
        autoFocus
        data-autofocus
      />
      {error && (
        <p className="err" id="email-code-err" role="alert">
          <CircleAlert size={16} className="flex-none" /> {error}
        </p>
      )}
    </div>
  );
}
