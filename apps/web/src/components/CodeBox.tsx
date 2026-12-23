import { useRef, useState } from 'react';
import { Check, Copy, Share2 } from 'lucide-react';
import { useSnack } from './Snackbar';

/** An address, code or token, with Copy, and Share where the browser has it (phones, mostly). */
export function CodeBox({ code, label }: { code: string; label: string }) {
  const say = useSnack();
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard over plain http: select it instead.
      if (ref.current) window.getSelection()?.selectAllChildren(ref.current);
      say('Selected. Press Ctrl+C to copy.');
    }
  };
  return (
    <div className="flex items-start gap-1 rounded-[12px] bg-surface-2 py-1 pr-1 pl-4">
      <code ref={ref} className="min-w-0 flex-1 py-2.5 font-mono text-[14px] leading-6 break-all">
        {code}
      </code>
      {'share' in navigator && (
        <button
          type="button"
          className="iconbtn flex-none"
          onClick={() => void navigator.share({ text: code }).catch(() => {})}
          aria-label={`Share ${label}`}
        >
          <Share2 size={20} />
        </button>
      )}
      <button
        type="button"
        className="iconbtn flex-none"
        onClick={() => void copy()}
        aria-label={copied ? 'Copied' : `Copy ${label}`}
      >
        {copied ? <Check size={20} className="text-primary" /> : <Copy size={20} />}
      </button>
    </div>
  );
}
