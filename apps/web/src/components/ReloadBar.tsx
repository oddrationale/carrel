import { useSyncExternalStore } from 'react';
import { pageIsOld } from '../lib/api';

/** Shown when the server was updated while this tab was open. Stays until the page is reloaded. */
export function ReloadBar() {
  const old = useSyncExternalStore(pageIsOld.subscribe, pageIsOld.get);
  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-[calc(16px+var(--safe-top))] z-[70] flex justify-center px-4"
      role="status"
    >
      {old && (
        <div className="snack" data-testid="reload-bar">
          <span>Carrel was updated. Reload this page to use the new version.</span>
          <button type="button" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      )}
    </div>
  );
}
