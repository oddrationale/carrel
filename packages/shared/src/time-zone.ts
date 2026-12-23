/**
 * Days in someone's time zone. A zone is an IANA name ("Europe/Paris") and a day is "2026-12-23".
 * Plain Intl, because it has to work in Node, in browsers and in the Android app's Hermes.
 */

const clocks = new Map<string, Intl.DateTimeFormat>();

function clockOf(zone: string): Intl.DateTimeFormat {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    clocks.set(zone, clock);
  }
  return clock;
}

/** What the clock on the wall says there, as if it were UTC. */
function wallTime(zone: string, at: number): number {
  const p: Record<string, number> = {};
  for (const { type, value } of clockOf(zone).formatToParts(at)) p[type] = Number(value);
  // (Some engines call midnight 24:00.)
  return Date.UTC(p.year!, p.month! - 1, p.day, p.hour! % 24, p.minute, p.second);
}

const offset = (zone: string, at: number) => wallTime(zone, at) - Math.floor(at / 1000) * 1000;

/** The name as this device writes it, or undefined when it doesn't know the zone. An offset ("+02:00") isn't a name. */
export function knownTimeZone(name: unknown): string | undefined {
  if (typeof name !== 'string' || !/^[A-Za-z]/.test(name)) return undefined;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** The zone this device (or server) is set to. */
export function deviceTimeZone(): string | undefined {
  try {
    return knownTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return undefined;
  }
}

const HOUR = 3_600_000;
const iso = (utc: number) => new Date(utc).toISOString().slice(0, 10);

/** The day it is there. */
export const dayIn = (zone: string, at: Date): string => iso(wallTime(zone, at.getTime()));

/** "2026-02-28" and 1 make "2026-03-01". */
export const addDays = (day: string, n: number): string =>
  iso(Date.parse(`${day}T00:00:00Z`) + n * 24 * HOUR);

/** When a day starts there: midnight, or the first moment after it where the clock skips midnight. */
export function startOfDay(zone: string, day: string): Date {
  const midnight = Date.parse(`${day}T00:00:00Z`);
  // Midnight by the offset from before it and by the one from after it. They differ when the clock changes that
  // night, and then the earlier one that is in the day counts: midnight can come twice.
  const starts = [midnight - 15 * HOUR, midnight + 13 * HOUR]
    .map((near) => midnight - offset(zone, near))
    .filter((at) => iso(wallTime(zone, at)) >= day);
  return new Date(Math.min(...starts));
}

/** Whether days start at the same moment in both for the coming year (looking once a week): also two names of one zone. */
export function sameDays(a: string, b: string, now = Date.now()): boolean {
  if (a === b) return true;
  for (let week = 0; week <= 52; week++) {
    const at = now + week * 7 * 24 * HOUR;
    if (offset(a, at) !== offset(b, at)) return false;
  }
  return true;
}

/** This device's zone, when someone's study days would start at another time by it. */
export function otherTimeZone(kept: string, device = deviceTimeZone()): string | undefined {
  if (!device) return undefined;
  return knownTimeZone(kept) && sameDays(kept, device) ? undefined : device;
}

/**
 * The zone a device reports as `deviceTimeZone` in `PATCH /settings`: its own, and only for someone whose settings
 * have no zone yet. (Never as `timeZone`, which changes the zone of someone who has one.)
 */
export function firstTimeZone(
  settings: { timeZone?: string } | undefined,
  device = deviceTimeZone(),
): string | undefined {
  return settings && !settings.timeZone ? device : undefined;
}

/** Browsers and servers still use some names that the places themselves don't. */
const RENAMED: Record<string, string> = {
  Asmera: 'Asmara',
  Calcutta: 'Kolkata',
  Coral_Harbour: 'Atikokan',
  Enderbury: 'Kanton',
  Faeroe: 'Faroe',
  Godthab: 'Nuuk',
  Katmandu: 'Kathmandu',
  Kiev: 'Kyiv',
  Ponape: 'Pohnpei',
  Rangoon: 'Yangon',
  Saigon: 'Ho Chi Minh City',
  Truk: 'Chuuk',
};

/** "America/New_York" is "New York". */
export function timeZoneLabel(zone: string): string {
  const place = zone.split('/').at(-1)!;
  return RENAMED[place] ?? place.replaceAll('_', ' ');
}

/** The weeks up to today, Monday first, for a calendar of study days. */
export function calendarWeeks(today: string, weeks: number): { day: string; future: boolean }[][] {
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const first = addDays(today, -weekday - (weeks - 1) * 7);
  return Array.from({ length: weeks }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const day = addDays(first, w * 7 + d);
      return { day, future: day > today };
    }),
  );
}
