import { useNavigate } from '@tanstack/react-router';
import { Sparkles } from 'lucide-react';
import { setAsking, showChat, useAskBeside, useAsking, useOwnAgent } from '../lib/ask';

/** Opens Ask Carrel: the chat that was open last or, from a book, a new one about it. Only there when it's on. */
export function AskButton({ about, className = '' }: { about?: string; className?: string }) {
  const on = useOwnAgent()?.on;
  const beside = useAskBeside();
  const { open } = useAsking();
  const navigate = useNavigate();
  if (!on) return null;
  const label = about === undefined ? 'Ask Carrel' : 'Ask about this book';
  return (
    <button
      type="button"
      className={`btn btn-sm btn-text max-sm:w-10 max-sm:!px-0 ${className}`}
      aria-label={label}
      title={label}
      onClick={() => {
        if (about !== undefined) showChat(null, about);
        if (!beside) void navigate({ to: '/ask' });
        else setAsking({ open: about !== undefined || !open });
      }}
      data-testid="ask-button"
    >
      <Sparkles size={20} strokeWidth={1.75} aria-hidden />
      <span className="max-sm:hidden">{label}</span>
    </button>
  );
}
