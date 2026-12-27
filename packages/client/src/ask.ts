/** Under "Ask Carrel" in the settings, the same on web and Android. */
const ASK_NOTE = 'Uses a paid AI service that sees your questions and library.';
export const askNote = (admin: boolean) =>
  admin ? ASK_NOTE : `${ASK_NOTE} Your admin can read your chats.`;

/** What a new chat about a book starts with */
export const askAbout = (title: string, authors: string) =>
  `About “${title}”${authors && ` by ${authors}`}: `;
