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

/** Money as the design writes it: "$5.80", "$0.70"; whole dollars from $10 up ("$58"), or always with `whole`. */
export function usd(n: number, opts: { whole?: boolean } = {}): string {
  const v = Math.max(0, n);
  if (opts.whole || v >= 10) return `$${Math.round(v).toLocaleString('en-US')}`;
  return `$${v.toFixed(2)}`;
}

/** A limit or ceiling: "$10", "$7", "$12.50". */
export function usdLimit(n: number): string {
  return Number.isInteger(n) ? `$${n.toLocaleString('en-US')}` : `$${n.toFixed(2)}`;
}

/** "about 25 minutes", "about 3 hours", "about 1 hour 20 minutes" */
export function aboutDuration(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `about ${plural(m, 'minute')}`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h >= 3 || r < 5) return `about ${plural(Math.round(m / 60), 'hour')}`;
  return `about ${plural(h, 'hour')} ${plural(r, 'minute')}`;
}

/** "144,000 characters", "1.2 million characters" */
export function characters(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')} million characters`;
  if (n >= 10_000) return `${(Math.round(n / 1000) * 1000).toLocaleString('en-US')} characters`;
  return `${n.toLocaleString('en-US')} characters`;
}
