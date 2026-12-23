import { useState } from 'react';
import { Ellipsis, Share, Smartphone, X } from 'lucide-react';
import { isIOS, isIOSSafari, isStandalone } from '../lib/ios';
import { usePref } from '../lib/prefs';
import { Dialog } from './Dialog';

/** On an iPhone or iPad, and not opened from the home screen already. */
export const canInstall = isIOS && !isStandalone;

/** In the words iOS uses. */
export function InstallSteps() {
  const icon = 'mx-0.5 inline-block align-[-3px]';
  return (
    <ol className="flex list-decimal flex-col gap-3 pl-5 text-body">
      <li>
        Tap <Share size={18} className={icon} aria-hidden /> Share. If you don’t see it, tap{' '}
        <Ellipsis size={18} className={icon} aria-label="the button with three dots" /> first.
      </li>
      <li>Scroll down and tap Add to Home Screen.</li>
      <li>Leave Open as Web App on, if it’s there, and tap Add.</li>
    </ol>
  );
}

/** How to put Carrel on the home screen. */
export function InstallDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Add Carrel to your home screen" closeButton>
      <InstallSteps />
      <p className="mt-4 text-caption text-text-muted">
        Then open Carrel from its new icon. You may have to sign in there once more. A code for that
        is in Settings, under Devices and password.
        {!isIOSSafari && ' These are the steps in Safari; other browsers may differ.'}
      </p>
    </Dialog>
  );
}

/** Shown in the library in Safari on an iPhone or iPad until it is closed, once for good. */
export function InstallHint() {
  const [closed, setClosed] = usePref('install.hintClosed', false);
  const [open, setOpen] = useState(false);
  if (!canInstall || !isIOSSafari || closed) return null;
  return (
    <aside
      className="tonal-card flex items-start gap-3 py-3 pr-1 pl-4"
      aria-label="Add Carrel to your home screen"
      data-testid="install-hint"
    >
      <Smartphone size={22} strokeWidth={1.75} className="mt-0.5 flex-none" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-body">Carrel can have its own icon on your home screen.</p>
        <button
          type="button"
          className="btn btn-sm btn-text -ml-3"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
        >
          Show how
        </button>
      </div>
      <button
        type="button"
        className="iconbtn -mt-2"
        onClick={() => setClosed(true)}
        aria-label="Close, and don’t show this again"
      >
        <X size={20} />
      </button>
      <InstallDialog open={open} onClose={() => setOpen(false)} />
    </aside>
  );
}
