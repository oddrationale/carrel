/** Words of Ask Carrel, the same in the web app and the Android app. (The chat itself: chat.ts.) */
export const ASK_WORDS = {
  about: 'Each question costs money. LangSmith and Anthropic get what you ask and what it reads.',
  full: 'With Full access it can also change, delete and share. It asks before deleting or sharing.',
};

/** What a new chat about a book starts with */
export const askAbout = (title: string, authors: string) =>
  `About “${title}”${authors && ` by ${authors}`}: `;
