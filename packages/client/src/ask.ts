/** Words of Ask Carrel, the same in the web app and the Android app. (The chat itself: chat.ts.) */
export const ASK_WORDS = {
  about:
    'Answers questions about your books. Each question costs money. LangSmith and Anthropic get what you ask and what it reads.',
  full: 'Full access: it can also add, change, delete and share books, notes and cards, scan watched folders and make backups. It asks you before it deletes or shares.',
};

/** What a new chat about a book starts with */
export const askAbout = (title: string, authors: string) =>
  `About “${title}”${authors && ` by ${authors}`}: `;
