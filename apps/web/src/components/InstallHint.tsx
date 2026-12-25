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
        Tap <Share size={18} className={icon} aria-hidden /> Share. If it isn’t there, tap{' '}
        <Ellipsis size={18} className={icon} aria-label="More" /> first.
      </li>
      <li>Tap Add to Home Screen.</li>
      <li>Turn on Open as Web App, then tap Add.</li>
    </ol>
  );
}

/** How to put Carrel on the home screen. */
export function InstallDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Add Carrel to your home screen" closeButton>
      <InstallSteps />
      <p className="mt-4 text-caption text-text-muted">
        {!isIOSSafari && 'Use Safari for these steps. '}Then open Carrel from the new icon. To sign
        in, get a code in Settings → Devices and password.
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
        <p className="text-body">Add Carrel to your home screen.</p>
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
        aria-label="Dismiss"
      >
        <X size={20} />
      </button>
      <InstallDialog open={open} onClose={() => setOpen(false)} />
    </aside>
  );
}
