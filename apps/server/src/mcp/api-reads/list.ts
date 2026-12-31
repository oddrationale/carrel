/**
 * What agents may do with each operation of the API through `run_read_operation` (tools.ts). Every operation is on this
 * list by its name in the API's own document, so a new one isn't open to agents until somebody has decided about it
 * here: test/api-reads.test.ts fails before that.
 */
import type { IdKind } from '../../services/short-ids.js';

/**
 * How one value of an answer is told. `text`: words from a book, a file or a person. `long`: the same, never cut.
 * `value`: a number, a date or one of a few words of Carrel's own. `job`: the id of work. The others are ids of
 * something, and go out short.
 */
export type Shown = 'text' | 'long' | 'value' | 'job' | IdKind;

/** An operation that agents can run. It has to read, and to take an access token: the test checks that too. */
export interface Runs {
  gives: string;
  /** Its route takes Full access: a Read only connection isn't offered it. */
  full?: true;
  /** Other words somebody might look for it with */
  words: string;
  /** The arguments that agents can send, and what they are. An id has the name that it has in the tools. */
  takes: Record<string, string>;
  /** What the API calls those */
  names?: Record<string, string>;
  /** It gives a part of a list at a time, with `limit` and `offset`. Any other list is cut here. */
  pages?: true;
  /** Without one of these arguments a tool does the same. */
  needsOneOf?: { args: string[]; tool: string };
  /** All that agents get of an answer: what isn't named here is left out, such as links and what a tool shows already. */
  shows: Record<string, Shown>;
}

type Listed =
  | Runs
  /** A tool does this, or it's a part of what the tool does. */
  | { tool: string; words: string }
  /** It changes something, or starts work. The tools for that ask first. */
  | 'changes'
  /** For people in the apps: accounts, signing in, connections, the server. `connectedAgent` refuses these by itself. */
  | 'people'
  /** Of use only to the apps: pictures, files, timings and the like. */
  | 'apps';

const FORMATS = 'one or more of ebook, pdf, audiobook, readalong, with commas between';

export const OPERATIONS: Record<string, Listed> = {
  // ---------------------------------------------------------------- what agents can run
  listSeries: {
    gives: 'Every series, and how many books of it there are',
    words: 'sequel volume trilogy saga',
    takes: {},
    shows: { 'items.name': 'text', 'items.bookCount': 'value' },
  },
  listBooks: {
    gives:
      'Books of one series in order, or with or without an ebook, PDF, audiobook or read-along, or that only the user sees',
    words: 'series sequel volume format missing without private filter narrow added read-along',
    takes: {
      series: 'a series, by its name',
      has: FORMATS,
      lacks: 'the same, for what a book doesn’t have',
      audience: 'private (only the user sees them) or everyone',
      q: 'words in the title or author',
      author_id: 'only by this author',
      shelf_id: 'only on this shelf',
      whose: 'mine or shared',
      sort: 'title, author, added or opened',
    },
    names: { author_id: 'author', shelf_id: 'shelf' },
    pages: true,
    needsOneOf: { args: ['series', 'has', 'lacks', 'audience'], tool: 'search_library' },
    shows: {
      'items.id': 'book',
      'items.title': 'text',
      'items.authors.name': 'text',
      'items.series.name': 'text',
      'items.series.index': 'value',
      'items.formats': 'value',
      'items.addedAt': 'value',
      'items.progress.fraction': 'value',
      'items.progress.updatedAt': 'value',
    },
  },
  listBookmarks: {
    gives: 'The user’s bookmarks in books they can open',
    words: 'bookmarks marked saved page chapter reading listening',
    takes: {},
    shows: {
      'items.editionId': 'edition',
      'items.name': 'text',
      'items.label': 'text',
      'items.fraction': 'value',
      'items.createdAt': 'value',
    },
  },
  listHighlights: {
    gives: 'The user’s highlights and their notes in books they can open',
    words: 'highlights passages quotes annotations color colour',
    takes: {},
    shows: {
      'items.editionId': 'edition',
      'items.text': 'long',
      'items.note': 'long',
      'items.label': 'text',
      'items.color': 'value',
      'items.fraction': 'value',
      'items.createdAt': 'value',
    },
  },
  getReadingProgress: {
    gives: 'When the user last read or listened to an edition',
    words: 'progress place history date time recently',
    takes: { edition_id: 'as get_book gives it' },
    names: { edition_id: 'editionId' },
    shows: { fraction: 'value', updatedAt: 'value' },
  },
  getEdition: {
    gives: 'When an edition was added, and how large its files are',
    words: 'size storage space megabytes date',
    takes: { edition_id: 'as get_book gives it' },
    names: { edition_id: 'id' },
    shows: { addedAt: 'value', sizeBytes: 'value' },
  },
  getStudyStats: {
    gives:
      'Flashcard statistics: reviews today and in 30 days, how many were remembered, on which days the user studied, and how many come due in the next two weeks',
    words: 'statistics retention history streak forecast upcoming study learning minutes progress',
    takes: {},
    shows: {
      reviewsToday: 'value',
      reviews30d: 'value',
      retention30d: 'value',
      retentionSamples: 'value',
      minutesToday: 'value',
      studyDays: 'value',
      'forecast.date': 'value',
      'forecast.count': 'value',
    },
  },
  getStudySummary: {
    gives: 'About how many minutes today’s flashcards take, and what comes up after them',
    words: 'long time next soon study reviews',
    takes: {},
    shows: {
      minutes: 'value',
      'soon.count': 'value',
      'soon.bookTitle': 'text',
      'soon.inLabel': 'text',
    },
  },
  listJobs: {
    gives: 'The last 50 jobs in the background, for job_status to say more about',
    words: 'imports adding running failed work scan history',
    takes: { active: 'true: only the ones still going' },
    shows: {
      'items.id': 'job',
      'items.kind': 'value',
      'items.status': 'value',
      'items.label': 'text',
      'items.createdAt': 'value',
      'items.bookId': 'book',
    },
  },

  listProblemReports: {
    gives:
      'For the admin only: the problems that people reported with the apps, the open ones first, and who sent each',
    full: true,
    words: 'problem report reports bug issue feedback complaint tester broken wrong',
    takes: {},
    shows: {
      'items.from.name': 'text',
      'items.createdAt': 'value',
      'items.done': 'value',
      'items.text': 'long',
      'items.page': 'text',
      'items.system': 'text',
      'items.appVersion': 'value',
      'items.serverVersion': 'value',
      'items.screenshot': 'value',
    },
  },

  // ---------------------------------------------------------------- what a tool does
  getLibraryHome: {
    tool: 'library_overview',
    words: 'home overview reading listening now recent recently new total books',
  },
  listAuthors: { tool: 'library_overview', words: 'authors writers' },
  listShelves: { tool: 'library_overview', words: 'shelf shelves collections' },
  listDecks: { tool: 'library_overview', words: 'decks flashcards cards due' },
  searchLibrary: {
    tool: 'search_library',
    words: 'search find passages text words quote sentence',
  },
  searchBooks: { tool: 'search_library', words: 'search find books title author' },
  getBook: {
    tool: 'get_book',
    words:
      'book details description year editions narrator pages length place position finished unread shared sharing notes',
  },
  listDerivedItems: { tool: 'get_book', words: 'summaries notes guides transcripts' },
  getEditionContents: { tool: 'read_text', words: 'contents chapters sections' },
  getTranscript: { tool: 'read_text', words: 'transcript text' },
  getEditionAudio: { tool: 'read_text', words: 'audiobook chapters tracks times' },
  getDerivedItem: {
    tool: 'get_study_material',
    words: 'summary notes guide versions older history',
  },
  downloadDerivedContent: { tool: 'get_study_material', words: 'summary notes content' },
  getDeck: { tool: 'get_study_material', words: 'deck flashcards cards due' },
  downloadFile: { tool: 'get_download_links', words: 'file download epub pdf audio' },
  getEditionWorkFile: { tool: 'get_download_links', words: 'work file script paragraphs timing' },
  listTrash: { tool: 'list_upkeep', words: 'trash deleted removed books' },

  // ---------------------------------------------------------------- what is left out
  getBookCover: 'apps',
  listLibraryLetters: 'apps',
  getReadAlong: 'apps',
  getUploadProgress: 'apps',
  // (It gives the mark that a change goes through with. The tools get theirs after they asked.)
  previewChange: 'apps',
  downloadSkills: 'apps',
  // (Every book and shelf at once, for the copy the apps keep. Agents look with search_library.)
  getLibraryCatalog: 'apps',
  // (Beside it. Agents get the place in a book with library_overview, search_library and get_book.)
  listLibraryPlaces: 'apps',
  // (The MCP address and the skills, which a connected agent has. Any token may read it.)
  getConnectionInfo: 'apps',

  getServerStatus: 'people',
  getInvitation: 'people',
  getSignInSettings: 'people',
  getCurrentSession: 'people',
  listDevices: 'people',
  listPeopleAndInvitations: 'people',
  getConnectionRequest: 'people',
  listAccessTokens: 'people',
  getOwnAgent: 'people',
  listChats: 'people',
  getChat: 'people',
  listChatRuns: 'people',
  joinChat: 'people',
  getReportScreenshot: 'people',
  listAgentActivity: 'people',
  getPreferences: 'people',
  listViews: 'people',
  listImportIssues: 'people',
  getNextReviewCard: 'people',
  listStudyCards: 'people',
  streamLibraryEvents: 'people',
  getFileLink: 'people',
  getBookCoverLink: 'people',
  getEditionAudioLinks: 'people',
  listSourceFolders: 'people',
  browseSourceFolders: 'people',
  getStorageStatus: 'people',
  listBackups: 'people',
  downloadBackup: 'people',

  setOwnAgent: 'changes',
  sendToChat: 'changes',
  stopChat: 'changes',
  deleteChat: 'changes',
  sendSignInEmail: 'changes',
  reportProblem: 'changes',
  setProblemReport: 'changes',
  deleteProblemReport: 'changes',
  signInWithEmailCode: 'changes',
  sendEmailConfirmation: 'changes',
  confirmEmailAddress: 'changes',
  setServerPasswords: 'changes',
  setAskCarrelAccess: 'changes',
  removePerson: 'changes',
  deleteOwnAccount: 'changes',
  restorePerson: 'changes',
  createPersonSignInLink: 'changes',
  createInvitation: 'changes',
  withdrawInvitation: 'changes',
  sendInvitationEmailCode: 'changes',
  acceptInvitation: 'changes',
  setUpServer: 'changes',
  signInWithPassword: 'changes',
  signInWithCode: 'changes',
  signOutDevice: 'changes',
  createDeviceCode: 'changes',
  dismissSignInNotice: 'changes',
  signOutOtherDevices: 'changes',
  changePassword: 'changes',
  signOut: 'changes',
  addBook: 'changes',
  updateBook: 'changes',
  trashBook: 'changes',
  createShelf: 'changes',
  renameShelf: 'changes',
  deleteShelf: 'changes',
  addBookToShelf: 'changes',
  removeBookFromShelfWithBody: 'changes',
  removeBookFromShelf: 'changes',
  updateEdition: 'changes',
  deleteEdition: 'changes',
  saveReadingProgress: 'changes',
  saveBookmark: 'changes',
  deleteBookmark: 'changes',
  saveHighlight: 'changes',
  placeHighlight: 'changes',
  deleteHighlight: 'changes',
  saveView: 'changes',
  renameView: 'changes',
  deleteView: 'changes',
  addSourceFolder: 'changes',
  scanLibrary: 'changes',
  deleteSourceFolder: 'changes',
  resolveImportIssue: 'changes',
  cancelJob: 'changes',
  updatePreferences: 'changes',
  createCard: 'changes',
  updateCard: 'changes',
  deleteCard: 'changes',
  restoreCard: 'changes',
  undoReview: 'changes',
  reviewCard: 'changes',
  emptyTrash: 'changes',
  restoreBook: 'changes',
  deleteTrashedBook: 'changes',
  createBackup: 'changes',
  uploadFile: 'changes',
  startUpload: 'changes',
  uploadFilePiece: 'changes',
  finishUpload: 'changes',
  addEdition: 'changes',
  mergeBooks: 'changes',
  separateEdition: 'changes',
  addChapterAudio: 'changes',
  deleteReplacedAudio: 'changes',
  addReadAlongVersion: 'changes',
  addTranscriptVersion: 'changes',
  setBookSharing: 'changes',
  setEditionSharing: 'changes',
  setEditionHidden: 'changes',
  setDerivedSharing: 'changes',
  setDerivedHidden: 'changes',
  createDerivedItem: 'changes',
  updateDerivedItem: 'changes',
  deleteDerivedItem: 'changes',
  addDerivedVersion: 'changes',
  deleteDerivedVersion: 'changes',
  createAccessToken: 'changes',
  revokeAccessToken: 'changes',
  decideConnectionRequest: 'changes',
};
