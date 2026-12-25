import { androidCarrier } from '@/offline/android-carrier';

/**
 * An app that was opened by the notification of a download keeps that address: each time Android has ended it in
 * the background, it would come back on the downloads. Once nothing is coming any more it opens as always.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  const isOld = initial && /^carrel:\/*downloads\b/.test(path);
  return isOld && !androidCarrier?.state().ids.length ? '/' : path;
}
