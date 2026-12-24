/** "1:52", "10:23", "1:02:10" */
export function clock(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

/** "9 min", "1 h 12 min" */
export function left(ms: number): string {
  const sec = Math.max(0, ms / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  return `${Math.max(1, m)} min`;
}

export function plural(n: number, one: string, many = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, '')} ${units[i]}`;
}

export function pct(fraction: number | undefined): number {
  const f = Math.max(0, Math.min(1, fraction ?? 0));
  const p = Math.round(f * 100);
  return f > 0 && p === 0 ? 1 : p;
}

const rtf =
  typeof Intl !== 'undefined' ? new Intl.RelativeTimeFormat('en', { numeric: 'auto' }) : null;

/** "2 minutes ago", "yesterday" */
export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const diff = (new Date(iso).getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return 'just now';
  if (!rtf) return new Date(iso).toLocaleString();
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** "January 22, 2026 at 2:05 PM", as this device writes it: tells apart two things of one day. */
export const dateAndTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    dateStyle: 'long',
    timeStyle: 'short',
  });

/** "January 22" */
export const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });

/** Next-due caption for cards and decks: "Due now", "In 10 minutes", "Tomorrow", "In 3 days", "Dec 28". */
export function dueLabel(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  const diff = t - now;
  if (diff <= 0) return 'Due now';
  const min = Math.round(diff / 60000);
  if (min < 60) return `In ${plural(Math.max(1, min), 'minute')}`;
  const hours = Math.round(diff / 3600000);
  const today = new Date(now);
  const d = new Date(t);
  const dayDiff = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() -
      new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) /
      86400000,
  );
  if (dayDiff === 0) return `In ${plural(hours, 'hour')}`;
  if (dayDiff === 1) return 'Tomorrow';
  if (dayDiff < 7) return `In ${dayDiff} days`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Lowercase-first variant for mid-sentence use: "next due tomorrow". */
export function nextDueCaption(iso: string | undefined): string {
  const l = dueLabel(iso);
  if (!l) return '';
  if (l === 'Due now') return 'due now';
  if (l === 'Tomorrow') return 'next due tomorrow';
  if (l.startsWith('In ')) return 'next due in ' + l.slice(3);
  return 'next due ' + l;
}

/** Which volume of its series a book is, when that is known. */
export function volumeLabel(book: { series?: { index?: number } }): string | undefined {
  const index = book.series?.index;
  // (Halves and tenths are used for what comes between two volumes.)
  return index === undefined ? undefined : `Book ${Math.round(index * 100) / 100}`;
}

export function authorLine(authors: { name: string }[]): string {
  if (!authors.length) return 'Unknown author';
  if (authors.length <= 2) return authors.map((a) => a.name).join(' and ');
  return `${authors[0].name} and others`;
}

/** Shorter display title for very long Gutenberg-style titles ("Frankenstein; or, The modern Prometheus"). */
export function shortTitle(title: string): string {
  return title;
}
