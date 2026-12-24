import { Users } from 'lucide-react';

/** The small people icon beside something that everyone here sees. */
export function SharedMark({ size = 16 }: { size?: number }) {
  return (
    <span className="inline-flex flex-none text-text-muted" role="img" aria-label="Shared">
      <Users size={size} strokeWidth={1.75} />
    </span>
  );
}
