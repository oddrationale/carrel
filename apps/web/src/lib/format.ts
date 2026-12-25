export {
  ago,
  authorLine,
  fileSize as bytes,
  clock,
  day,
  dueLabel,
  hoursMinutes as left,
  nextDueCaption,
  pct,
  plural,
} from '@carrel/shared';

/** "January 22, 2026 at 2:05 PM", as this device writes it: tells apart two things of one day. */
export const dateAndTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    dateStyle: 'long',
    timeStyle: 'short',
  });
