/** "Report a problem": what goes along with a report, and the words of both apps. */

export const MAX_REPORT_TEXT = 2000;
export const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
/** The API level from which a server takes reports. */
export const REPORTS_SINCE = 30;

/** The words of the form, the same in both apps. */
export const REPORT_WORDS = {
  title: 'Report a problem',
  whoSees: 'Your admin sees this and your name.',
  field: 'What went wrong?',
  addScreenshot: 'Add screenshot',
  removeScreenshot: 'Remove screenshot',
  alsoSent: 'Also sent',
  appVersion: 'App version',
  serverVersion: 'Server version',
  page: 'Page',
  send: 'Send',
  sent: 'Report sent.',
  notAPicture: 'Choose a PNG, JPEG or WebP picture.',
  tooLarge: 'Choose a screenshot under 10 MB.',
  /** What a report starts with, when it was opened from a book or an answer. */
  aboutBook: (title: string) => `Book: “${title}”`,
  aboutAnswer: 'Ask Carrel answer',
} as const;

/** The kind of page someone was on. Never a title, search words or an id. */
export const REPORT_PAGES = [
  'Library',
  'Book',
  'Reader',
  'Player',
  'Study',
  'Review',
  'Notes',
  'Shelves',
  'Series',
  'Authors',
  'Upload books',
  'Downloads',
  'Trash',
  'Connections',
  'Devices',
  'People',
  'Backups',
  'Settings',
  'Sign in',
  'Other',
] as const;
export type ReportPage = (typeof REPORT_PAGES)[number];

const BY_NAME: Record<string, ReportPage> = {
  '': 'Library',
  library: 'Library',
  book: 'Book',
  read: 'Reader',
  reader: 'Reader',
  listen: 'Player',
  player: 'Player',
  review: 'Review',
  deck: 'Study',
  notes: 'Notes',
  shelves: 'Shelves',
  series: 'Series',
  authors: 'Authors',
  sources: 'Upload books',
  // (It was part of that page. A name of its own would be refused by servers from before.)
  attention: 'Upload books',
  downloads: 'Downloads',
  trash: 'Trash',
  connections: 'Connections',
  devices: 'Devices',
  people: 'People',
  backups: 'Backups',
  login: 'Sign in',
  setup: 'Sign in',
  code: 'Sign in',
  invite: 'Sign in',
  connect: 'Sign in',
  'sign-in': 'Sign in',
};

/**
 * The kind of page at an address of the web or the Android app. Nothing for Settings itself and for the report
 * pages: on the way there, the page before them is the one that counts.
 */
export function reportPage(path: string): ReportPage | undefined {
  const [first = '', second, third] = path.split('/').filter(Boolean);
  if (first === 'report' || first === 'reports') return;
  if (first === 'settings')
    return second && !second.startsWith('report') ? (BY_NAME[second] ?? 'Other') : undefined;
  // (The web has /books/:id, Android /books for a list.)
  if (first === 'books') return third === 'notes' ? 'Notes' : second ? 'Book' : 'Library';
  if (first === 'study') return second === 'review' ? 'Review' : 'Study';
  return BY_NAME[first] ?? 'Other';
}

let last: ReportPage = 'Settings';

/** An app says which page it shows, so that "Report a problem" knows the kind of the one before. */
export function sawPage(path: string) {
  last = reportPage(path) ?? last;
}

export const lastPage = () => last;
