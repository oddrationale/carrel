import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useSnackDialogGate } from './Snackbar';

/**
 * Modal dialog (centered on wide screens, a bottom sheet on phones). Traps focus, closes on Escape and
 * on a backdrop click, returns focus to the opener.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  closeButton = false,
  width = 520,
  labelledBy,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  closeButton?: boolean;
  width?: number;
  labelledBy?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const gate = useSnackDialogGate();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    gate(true);
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const first =
      el?.querySelector<HTMLElement>('[data-autofocus]') ??
      el?.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      );
    (first ?? el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      // With a dialog over a dialog, the keys are for the one on top.
      if (el !== [...document.querySelectorAll('.dialog')].at(-1)) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      } else if (e.key === 'Tab' && el) {
        const items = Array.from(
          el.querySelectorAll<HTMLElement>(
            'input:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], select, [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((n) => n.offsetParent !== null);
        if (!items.length) return;
        const firstEl = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      gate(false);
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, [open, gate]);

  if (!open) return null;
  return createPortal(
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy ?? (title ? id : undefined)}
        tabIndex={-1}
        style={{ maxWidth: width }}
      >
        {(title || closeButton) && (
          <div className="dialog-head">
            {title ? <h2 id={id}>{title}</h2> : <span />}
            {closeButton && (
              <button type="button" className="iconbtn -mr-3" onClick={onClose} aria-label="Close">
                <X size={22} />
              </button>
            )}
          </div>
        )}
        {!!children && <div className="dialog-body">{children}</div>}
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
