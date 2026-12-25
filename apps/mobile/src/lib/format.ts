import { hoursMinutes, pct } from '@carrel/client';

export {
  ago,
  authorLine,
  fileSize as bytes,
  clock,
  day,
  dayAndYear,
  dueLabel,
  hoursMinutes,
  nextDueCaption,
  plural,
} from '@carrel/client';

/** "9 min left", "1 h 5 min left" */
export const timeLeft = (ms: number) => `${hoursMinutes(ms)} left`;

export const percent = (fraction: number | undefined) => `${pct(fraction)}%`;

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
