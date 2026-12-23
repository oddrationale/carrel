/** Small formatting helpers shared by screens (copy follows the wiki's Design-decisions page). */

/** 1:52, 10:23, 1:02:10 */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** "9 min left", "1 h 5 min left" */
export function minutesLeft(ms: number): string {
  const min = Math.max(0, Math.ceil(ms / 60000));
  if (min < 60) return `${min} min left`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min left` : `${h} h left`;
}

/** "24 h 52 min" */
export function hoursMinutes(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} h ${m} min` : `${m} min`;
}

/** 1.1 MB, 412 MB, 1.4 GB */
export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

export function percent(fraction: number | undefined): string {
  return `${Math.round(Math.max(0, Math.min(1, fraction ?? 0)) * 100)}%`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "In 10 minutes", "In 3 days", "Tomorrow", "Now" for a future ISO time. */
export function relativeDue(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - now;
  if (ms <= 60_000) return 'Now';
  const min = Math.round(ms / 60000);
  if (min < 60) return `In ${plural(min, 'minute')}`;
  const h = Math.round(min / 60);
  if (h < 24) return `In ${plural(h, 'hour')}`;
  const d = Math.round(h / 24);
  if (d === 1) return 'Tomorrow';
  return `In ${plural(d, 'day')}`;
}

/** Caption form for deck rows: "next due tomorrow", "next due Monday", "next due Dec 28", "2 due in 10 minutes". */
export function nextDueCaption(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = new Date(iso);
  const ms = t.getTime() - now;
  if (ms <= 0) return 'due now';
  const min = Math.round(ms / 60000);
  if (min < 60) return `next due in ${plural(min, 'minute')}`;
  if (min < 12 * 60) return `next due in ${plural(Math.round(min / 60), 'hour')}`;
  const today = new Date(now);
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(t) - startOf(today)) / 86400000);
  if (days <= 0) return 'next due later today';
  if (days === 1) return 'next due tomorrow';
  if (days < 7) return `next due ${t.toLocaleDateString('en-US', { weekday: 'long' })}`;
  return `next due ${t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

/** Decode the few entities the server escapes in snippets. */
export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/g, '’')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Split a server snippet ("… <mark>sea</mark> …") into plain and marked parts. */
export function splitMarks(snippet: string): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = [];
  const re = /<mark>(.*?)<\/mark>/gs;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(snippet))) {
    if (m.index > last)
      out.push({ text: decodeEntities(snippet.slice(last, m.index)), mark: false });
    out.push({ text: decodeEntities(m[1] ?? ''), mark: true });
    last = m.index + m[0].length;
  }
  if (last < snippet.length) out.push({ text: decodeEntities(snippet.slice(last)), mark: false });
  return out;
}

export function authorLine(authors: { name: string }[] | undefined): string {
  return (authors ?? []).map((a) => a.name).join(', ');
}

/** "just now", "5 minutes ago", "yesterday", "Dec 3, 2026" */
export function ago(iso: string, now = Date.now()): string {
  const min = Math.round((now - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${plural(min, 'minute')} ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${plural(hours, 'hour')} ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** "January 5" */
export const day = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

/** "Pip", "Pip and Ada", "Pip, Ada, and Bo" */
export const namesOf = (people: { name: string }[]): string => {
  const names = people.map((p) => p.name);
  const last = names.pop() ?? '';
  return names.length ? `${names.join(', ')}${names.length > 1 ? ',' : ''} and ${last}` : last;
};
