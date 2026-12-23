/** When a release may go live: not while the server scans or backs up, so that nothing is cut off. */

const MINUTE = 60_000;
/** Scans start on the hour and the half hour. Going live takes about 5 minutes. */
const AFTER_SCAN = 3;
const LAST_START = 20;
/** Around the daily backup, whose time is taken from when the last one was made. */
const BACKUP_BEFORE = 12;
const BACKUP_AFTER = 15;

/** How many milliseconds to wait from `now`. `daily` is when automatic backups were made. */
export function waitFor(now: Date, daily: Date[]): number {
  const free = (at: number) => {
    const d = new Date(at);
    const sinceScan = d.getUTCMinutes() % 30;
    if (sinceScan < AFTER_SCAN || sinceScan > LAST_START) return false;
    const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
    return daily.every((b) => {
      const at = b.getUTCHours() * 60 + b.getUTCMinutes();
      const until = (at - minute + 1440) % 1440;
      const since = (minute - at + 1440) % 1440;
      return until > BACKUP_BEFORE && since > BACKUP_AFTER;
    });
  };
  if (free(now.getTime())) return 0;
  let at = Math.ceil((now.getTime() + 1) / MINUTE) * MINUTE;
  while (!free(at)) at += MINUTE;
  return at - now.getTime();
}
