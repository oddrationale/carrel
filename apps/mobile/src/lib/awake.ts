import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useEffect, useId } from 'react';

/** Android stops the app soon after the screen goes off, and with it a download or an upload. */
export function useAwake(busy: boolean) {
  const id = useId();
  useEffect(() => {
    if (!busy) return;
    void activateKeepAwakeAsync(id).catch(() => {});
    return () => void deactivateKeepAwake(id).catch(() => {});
  }, [busy, id]);
}
