/**
 * Typed fetch client for the Carrel API. Works in browsers and React Native (uses global fetch only).
 */
import type {
  AlignmentResponse,
  AudioLinks,
  AudioResponse,
  AuthResponse,
  Backup,
  BackupsResponse,
  EmptyTrashResponse,
  TrashResponse,
  AuthorsResponse,
  BookDetail,
  BooksQuery,
  BooksResponse,
  BookLettersQuery,
  BookLettersResponse,
  BrowseResponse,
  Card,
  CreateCardRequest,
  CreateSourceRequest,
  DeckResponse,
  DecksResponse,
  Edition,
  JobsResponse,
  LibraryCatalog,
  LibraryPlacesResponse,
  LibraryHome,
  LoginRequest,
  ConfirmEmailCodeRequest,
  ConfirmEmailRequest,
  EmailCodeResponse,
  EmailCodeSignInRequest,
  EmailSignInRequest,
  SignInSettings,
  SignOutOthersRequest,
  MeResponse,
  NeedsLookActionRequest,
  NeedsLookResponse,
  OkResponse,
  PatchBookRequest,
  PatchCardRequest,
  PatchSettingsRequest,
  Bookmark,
  BookmarkList,
  PutBookmarkRequest,
  Highlight,
  HighlightList,
  PlaceHighlightRequest,
  PutHighlightRequest,
  Progress,
  PutProgressRequest,
  ReviewNextResponse,
  ReviewRequest,
  ReviewResponse,
  ScanResponse,
  SearchQuery,
  SearchBooksQuery,
  SearchResult,
  SeriesResponse,
  Settings,
  SetupRequest,
  Shelf,
  ShelvesResponse,
  SavedView,
  SaveViewRequest,
  ViewsResponse,
  Source,
  StorageStatus,
  StatusResponse,
  StudyStats,
  StudySummary,
  StudyCards,
  TocResponse,
  UndoRequest,
  UndoResponse,
  CoverSize,
  CreateEditionRequest,
  HideEditionRequest,
  MoveIntoBookRequest,
  ShareBooksRequest,
  ShareBooksResponse,
  ShareEditionRequest,
  DerivedItemDetail,
  PatchEditionRequest,
  TranscriptResponse,
  StartUploadRequest,
  Upload,
  UploadProgress,
  AccessTokensResponse,
  ConnectionsResponse,
  CreateAccessTokenRequest,
  CreateAccessTokenResponse,
  ChangePasswordRequest,
  CodeSignInRequest,
  DevicesResponse,
  MediaLink,
  OAuthDecisionRequest,
  OAuthDecisionResponse,
  OAuthRequestResponse,
  OwnAgent,
  ChatsResponse,
  TokenActivityResponse,
  TokenScope,
  AcceptInvitationRequest,
  InvitationDetails,
  InvitationEmailRequest,
  InviteRequest,
  InviteResponse,
  NewBookRequest,
  NewReportRequest,
  ProblemReportsResponse,
  NewBookResponse,
  OneTimeCode,
  PeopleResponse,
  PreviewRequest,
  PreviewResponse,
} from '@carrel/shared';

export type * from '@carrel/shared';
export { editionsThatCount, finishedAt, libraryLists, pct, placeInBook } from '@carrel/shared';
export {
  ago,
  authorLine,
  clock,
  day,
  dayAndYear,
  dueLabel,
  nextDueCaption,
  plural,
  fileSize,
} from '@carrel/shared';
export {
  CHOOSE_FILE,
  fileDetails,
  fileGroups,
  fileLabel,
  fileLine,
  fileMoves,
  hoursMinutes,
  olderAudio,
  copyWords,
  NOT_DELETED,
  openable,
  readable,
  readEdition,
  studyLine,
} from '@carrel/shared';
export { PASSAGE_BOOK_PAGE_SIZE } from '@carrel/shared';
export { onlyTheirsLine } from '@carrel/shared';
export {
  MAX_REPORT_TEXT,
  MAX_SCREENSHOT_BYTES,
  REPORTS_SINCE,
  REPORT_WORDS,
  sawPage,
  lastPage,
  PRIVACY_URL,
  TERMS_URL,
} from '@carrel/shared';
export {
  booksOnShelf,
  changeBookSelection,
  emptyBookSelection,
  searchBooksHeading,
  sharingSelection,
} from '@carrel/shared';
export {
  allShelves,
  bookFactsLine,
  deleteShelfText,
  SHELF_LIBRARIES,
  shelfGroups,
  shelfSharedLine,
  shelvesFor,
} from '@carrel/shared';
export {
  filterChips,
  filterQuery,
  goneFromView,
  FORMAT_NAMES,
  FORMAT_ORDER,
  hasTwoLibraries,
  isFiltered,
  isFrontPage,
  knownViews,
  LIBRARY_NAMES,
  librarySearch,
  placeName,
  placeOf,
  sameSeries,
  sameView,
  unfiltered,
  VIEW_NAME_MAX,
  sameAsView,
  viewChanged,
  viewFilters,
  viewSearch,
  volumeLabel,
  wishFor,
  withWish,
} from '@carrel/shared';
export { loadBookPages } from './book-pages.js';
export { BOOK_FILES, booksOf, createBookSender, sendingText } from './send-books.js';
export type { BookSender, Sending } from './send-books.js';
export { createFileAdder } from './add-file.js';
export type { AddFileOptions, AddingFile } from './add-file.js';
export { pace, sendFile } from './send-file.js';
export type { FileToSend, Piece, Sent, Wire } from './send-file.js';
export { isFromReader, readerLink } from './reader-links.js';
export { createCardAnswers, newAnswerId } from './answers.js';
export type { AnswerStore, UnsureAnswer } from './answers.js';
export { createServerClock } from './clock.js';
export { SCREEN_IDLE_MS, screenAwake } from './screen-awake.js';
export { volumeButtonsTurn } from './volume-buttons.js';
export type { Moment, ServerClock } from './clock.js';
export { createPlaceKeeper, createPlaceSender, followReading, isRefused } from './places.js';
export type { PlaceStore, PlaceToKeep, UnsavedPlace } from './places.js';
export {
  hasRetention,
  isAiMade,
  provenanceLine,
  editionName,
  extentLabel,
  matchesBook,
  splitEditions,
  derivedKindLabel,
  isReadableDerived,
  parseMarkdown,
  inlineText,
  connectedBy,
  connectHint,
  detailsLabel,
  FULL_ACCESS,
  scopeLabel,
  readOnFrom,
  canChangeBook,
  canChangeEdition,
  editionProvenance,
  sharedLine,
  aboutLine,
  editionSharedLine,
  editionSharing,
  editionSharingDone,
  derivedSeenBy,
  bookSeenBy,
  editionSeenBy,
  ONLY_YOU,
  othersProvenanceLine,
  separateWords,
  derivedSharing,
  deleteItemTitle,
  EDITION_SHARING,
  effectWords,
  NOTHING_TO_SHARE,
  seenFileLine,
  seenItemLine,
  staysHidden,
  OTHERS_KEEP,
  SHARED_IN_TRASH,
  notesLostLine,
  notesOthersLose,
  fileLines,
  MERGE_AS,
  keptPrivate,
  mergeWords,
  type MergeAs,
  passwordsLine,
  DELETE_ACCOUNT,
  passwordsOffWords,
  onlyYouLine,
  sharingWords,
  shareMany,
  API_LEVEL,
  API_LEVEL_HEADER,
  appIsTooOld,
  calendarWeeks,
  firstTimeZone,
  otherTimeZone,
  timeZoneLabel,
} from '@carrel/shared';
export type { EditionSharing, ManyShared, MdBlock, MdInline } from '@carrel/shared';

import {
  AGREED_HEADER,
  API_LEVEL,
  API_LEVEL_HEADER,
  APP_TOO_OLD,
  MIN_SERVER_API_LEVEL,
  parseApiLevel,
  SERVER_TIME_HEADER,
} from '@carrel/shared';

export const API_PREFIX = '/api/v1';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;
  constructor(status: number, code: string, message: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
  get isNotFound(): boolean {
    return this.status === 404;
  }
}

export interface ClientOptions {
  /** e.g. "https://carrel.example.com" or "" for same origin */
  baseUrl: string;
  /** Returns the bearer token (mobile). Omit on web, where the httpOnly cookie is used. */
  getToken?: () => string | null | undefined;
  /** fetch credentials mode; defaults to "include" so the session cookie is sent. */
  credentials?: RequestCredentials;
  /** Custom fetch (tests, RN polyfills). Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** Called on any 401 response, e.g. to send the user to sign-in. */
  onUnauthorized?: (err: ApiError) => void;
  /** Called when the server refuses this app as too old (426). */
  onTooOld?: () => void;
  /** Called with the server's API level on every answer that has it. */
  onServerLevel?: (level: number) => void;
  /** Called with what the server's clock showed when it answered. */
  onServerTime?: (time: number) => void;
}

type Query = Record<string, string | number | boolean | undefined | null>;

function qs(q?: Query): string {
  if (!q) return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

const enc = encodeURIComponent;
const JSON_BODY = { 'Content-Type': 'application/json' };

export function createClient(opts: ClientOptions) {
  // (The address as typed, without the slashes at its end.)
  let end = opts.baseUrl.length;
  while (opts.baseUrl[end - 1] === '/') end--;
  const base = opts.baseUrl.slice(0, end);
  let heardLevel: number | undefined;
  const doFetch: typeof fetch = opts.fetch ?? ((...args) => globalThis.fetch(...args));

  /** Send a request with this app's headers; an answer that isn't ok throws an ApiError. */
  async function send(
    path: string,
    init: {
      method: string;
      headers?: Record<string, string>;
      body?: BodyInit;
      signal?: AbortSignal;
    },
    /** What it came with, for the few answers where that matters */
    onAnswer?: (answer: { status: number; headers: Headers }) => void,
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      [API_LEVEL_HEADER]: String(API_LEVEL),
      ...init.headers,
    };
    const token = opts.getToken?.();
    if (token) headers.Authorization = `Bearer ${token}`;
    let res: Response;
    let serverLevel: number | undefined;
    let text: string;
    try {
      res = await doFetch(`${base}${API_PREFIX}${path}`, {
        ...init,
        headers,
        credentials: opts.credentials ?? 'include',
      });
      serverLevel = parseApiLevel(res.headers.get(API_LEVEL_HEADER));
      // All of Carrel's answers have it. This one is from something in between: a proxy while the server restarts, or
      // the sign-in page of a Wi-Fi. That is no answer, whatever it says.
      // (But a proxy knows best what is too large for it.)
      if (serverLevel === undefined && res.status !== 413)
        throw new Error('This isn’t Carrel’s answer.');
      const time = Number(res.headers.get(SERVER_TIME_HEADER));
      if (time) opts.onServerTime?.(time);
      // (The connection can also go while the answer comes in.)
      text = await res.text();
    } catch (e) {
      throw new ApiError(0, 'network_error', 'Can’t reach the server. Check your connection.', e);
    }
    if (serverLevel !== undefined) {
      heardLevel = serverLevel;
      opts.onServerLevel?.(serverLevel);
      // (No status: whatever was asked, nobody can say whether it was done, so nothing on the device is given up.)
      if (serverLevel < MIN_SERVER_API_LEVEL)
        throw new ApiError(0, 'server_too_old', 'Update the server.');
    }
    let data: unknown = undefined;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    onAnswer?.(res);
    // (Unchanged since the tag that was sent. Nothing else here sends one.)
    if (res.ok || res.status === 304) return data;
    const err =
      data && typeof data === 'object' && 'error' in data
        ? (data as { error?: { code?: string; message?: string } }).error
        : undefined;
    // A server that is a little older, without what this app asked for.
    const missing =
      res.status === 404 && err?.message === 'No such endpoint.' && serverLevel! < API_LEVEL;
    const apiErr = missing
      ? new ApiError(404, 'server_too_old', 'Update the server to use this.', data)
      : new ApiError(
          res.status,
          err?.code ?? `http_${res.status}`,
          err?.message ??
            (res.status === 413
              ? 'This file is too large.'
              : res.statusText || `Request failed (${res.status})`),
          data,
        );
    if (res.status === 401) opts.onUnauthorized?.(apiErr);
    if (res.status === 426 && err?.code === APP_TOO_OLD) opts.onTooOld?.();
    throw apiErr;
  }

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: Query,
  ): Promise<T> {
    const json = body === undefined ? {} : { headers: JSON_BODY, body: JSON.stringify(body) };
    return (await send(`${path}${qs(query)}`, { method, ...json })) as T;
  }

  const get = <T>(path: string, query?: Query) => request<T>('GET', path, undefined, query);
  const post = <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {});
  const put = <T>(path: string, body: unknown) => request<T>('PUT', path, body);
  const patch = <T>(path: string, body: unknown) => request<T>('PATCH', path, body);
  /** A change that says what was agreed to, if there was a preview of it. */
  const putAgreed = async <T>(path: string, body: unknown, mark?: string) =>
    (await send(path, {
      method: 'PUT',
      headers: { ...JSON_BODY, ...(mark ? { [AGREED_HEADER]: mark } : {}) },
      body: JSON.stringify(body),
    })) as T;
  const del = async <T>(path: string, mark?: string) =>
    (await send(path, {
      method: 'DELETE',
      ...(mark ? { headers: { [AGREED_HEADER]: mark } } : {}),
    })) as T;

  /**
   * Something whole that is kept as a copy, with the tag to ask with next time; null when nothing changed since `tag`.
   * Fails when the answer isn't whole, so what isn't in it is gone.
   */
  async function getWhole<T>(
    path: string,
    tag: string | undefined,
    isWhole: (body: Partial<T> | undefined) => boolean,
  ): Promise<{ tag: string | null; body: T } | null> {
    let status = 0;
    let newTag: string | null = null;
    const body = await send(
      path,
      { method: 'GET', headers: tag ? { 'If-None-Match': tag } : {} },
      (answer) => {
        status = answer.status;
        newTag = answer.headers.get('ETag');
      },
    );
    if (status === 304 && tag) return null;
    if (!isWhole(body as Partial<T> | undefined))
      throw new ApiError(status, 'bad_answer', 'Something went wrong. Try again.');
    return { tag: newTag, body: body as T };
  }

  /** Every book and shelf. */
  async function libraryCatalog(tag?: string) {
    const answer = await getWhole<LibraryCatalog>(
      '/library/catalog',
      tag,
      (a) => Array.isArray(a?.books) && Array.isArray(a.shelves),
    );
    return answer && { tag: answer.tag, catalog: answer.body };
  }

  /** POST /uploads with the file as the raw body. */
  const uploadFile = async (
    name: string,
    body: Blob | ArrayBuffer | Uint8Array,
    signal?: AbortSignal,
  ) =>
    (await send(`/uploads${qs({ name })}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: body as BodyInit,
      signal,
    })) as Upload;

  /** Absolute URL. It needs the session cookie or `authHeaders`: there's no sign-in in the address. */
  function mediaUrl(path: string): string {
    return /^https?:\/\//.test(path) ? path : `${base}${path.startsWith('/') ? '' : '/'}${path}`;
  }

  /** What other requests to the server than this client's own have to send. */
  function authHeaders(): Record<string, string> {
    const token = opts.getToken?.();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  const fileUrl = (fileId: string) => mediaUrl(`${API_PREFIX}/files/${enc(fileId)}`);
  const coverUrl = (bookId: string, size?: CoverSize) =>
    mediaUrl(`${API_PREFIX}/books/${enc(bookId)}/cover${size ? `?size=${size}` : ''}`);

  /** An address that works by itself, for what can't send headers. It's for one thing and for an hour. */
  const linkTo = async (path: string) => mediaUrl((await post<MediaLink>(`${path}/link`)).url);

  /** An audiobook with addresses for its tracks that work by themselves, for 12 hours. */
  async function audioLinks(editionId: string): Promise<AudioResponse> {
    const { tracks, chapters, durationMs } = await post<AudioLinks>(
      `/editions/${enc(editionId)}/audio/link`,
    );
    return { tracks: tracks.map((t) => ({ ...t, url: mediaUrl(t.url) })), chapters, durationMs };
  }

  return {
    baseUrl: base,
    request,
    mediaUrl,
    authHeaders,
    /** The live updates (server-sent events). */
    eventsUrl: () => mediaUrl(`${API_PREFIX}/events`),
    coverUrl,
    fileUrl,
    fileLink: (fileId: string) => linkTo(`/files/${enc(fileId)}`),
    coverLink: (bookId: string) => linkTo(`/books/${enc(bookId)}/cover`),
    audioLinks,

    // System and auth
    healthz: async (): Promise<OkResponse> => {
      const res = await doFetch(`${base}/healthz`);
      if (!res.ok) throw new ApiError(res.status, `http_${res.status}`, 'Server is not healthy');
      return (await res.json()) as OkResponse;
    },
    status: () => get<StatusResponse>('/status'),
    setup: (body: SetupRequest) => post<AuthResponse>('/setup', body),
    login: (body: LoginRequest) => post<AuthResponse>('/auth/login', body),
    logout: () => post<OkResponse>('/auth/logout'),
    me: () => get<MeResponse>('/me'),
    /** One's own account, not for whoever runs the server. Needs a sign-in from the last hour. */
    deleteAccount: () => del<OkResponse>('/me'),
    signInWithCode: (body: CodeSignInRequest) => post<AuthResponse>('/auth/code', body),
    devices: () => get<DevicesResponse>('/auth/devices'),
    signOutDevice: (id: string) => del<OkResponse>(`/auth/devices/${enc(id)}`),
    signOutOthers: (body: SignOutOthersRequest = {}) =>
      post<OkResponse>('/auth/sign-out-others', body),
    changePassword: (body: ChangePasswordRequest) => post<OkResponse>('/auth/password', body),
    /** A code to sign in on another device of one's own */
    codeForDevice: () => post<OneTimeCode>('/auth/device-code'),
    /** Put away the note that a sign-in link was made, on this device */
    helpSeen: () => post<OkResponse>('/auth/help-seen'),

    // People and invitations
    people: () => get<PeopleResponse>('/people'),
    setAskCarrelAccess: (id: string, allowed: boolean) =>
      put<OkResponse>(`/people/${enc(id)}/ask-carrel`, { allowed }),
    removePerson: (id: string) => del<OkResponse>(`/people/${enc(id)}`),
    bringBack: (id: string) => post<OkResponse>(`/people/${enc(id)}/restore`),
    signInLinkFor: (id: string) => post<OneTimeCode>(`/people/${enc(id)}/sign-in-link`),
    invite: (body: InviteRequest) => post<InviteResponse>('/invitations', body),
    takeBackInvitation: (id: string) => del<OkResponse>(`/invitations/${enc(id)}`),
    lookAtInvitation: (code: string) => post<InvitationDetails>('/auth/invitation', { code }),
    emailForInvitation: (body: InvitationEmailRequest) =>
      post<EmailCodeResponse>('/auth/invitation/email', body),
    acceptInvitation: (body: AcceptInvitationRequest) =>
      post<AuthResponse>('/auth/invitation/accept', body),
    /** Signing in by email (when the server can send it: `signIn` in `status`). */
    askForEmail: (body: EmailSignInRequest) => post<EmailCodeResponse>('/auth/login/email', body),
    signInWithEmailCode: (body: EmailCodeSignInRequest) =>
      post<AuthResponse>('/auth/login/email/code', body),
    signInSettings: () => get<SignInSettings>('/auth/sign-in'),
    /** To your own address as a test, or to a new one; `confirmEmail` takes the code. */
    sendConfirmation: (body: ConfirmEmailRequest) => post<EmailCodeResponse>('/auth/email', body),
    confirmEmail: (body: ConfirmEmailCodeRequest) => post<OkResponse>('/auth/email/confirm', body),
    /** Off: with everyone who can't sign in any more then, by id */
    turnPasswords: (on: boolean, leaveOut?: string[]) =>
      put<OkResponse>('/auth/passwords', { on, ...(leaveOut ? { leaveOut } : {}) }),

    // Library
    libraryCatalog,
    /** Where they were last in each book. */
    libraryPlaces: () => get<LibraryPlacesResponse>('/library/places'),
    libraryHome: () => get<LibraryHome>('/library/home'),
    books: (query?: BooksQuery) => get<BooksResponse>('/books', query as Query),
    bookLetters: (query?: BookLettersQuery) =>
      get<BookLettersResponse>('/library/letters', query as Query),
    searchBooks: (query: SearchBooksQuery) =>
      get<BooksResponse>('/library/search-books', query as Query),
    book: (id: string) => get<BookDetail>(`/books/${enc(id)}`),
    updateBook: (id: string, body: PatchBookRequest) =>
      patch<BookDetail>(`/books/${enc(id)}`, body),
    /** Moves the book to the trash. */
    deleteBook: (id: string) => del<OkResponse>(`/books/${enc(id)}`),
    trash: () => get<TrashResponse>('/trash'),
    restoreBook: (id: string) => post<OkResponse>(`/trash/${enc(id)}/restore`),
    deleteFromTrash: (id: string) => del<OkResponse>(`/trash/${enc(id)}`),
    emptyTrash: () => del<EmptyTrashResponse>('/trash'),
    authors: () => get<AuthorsResponse>('/authors'),
    series: () => get<SeriesResponse>('/series'),
    views: () => get<ViewsResponse>('/views'),
    saveView: (body: SaveViewRequest) => post<SavedView>('/views', body),
    renameView: (id: string, name: string) => patch<SavedView>(`/views/${enc(id)}`, { name }),
    deleteView: (id: string) => del<OkResponse>(`/views/${enc(id)}`),
    shelves: () => get<ShelvesResponse>('/shelves'),
    /** With `shared`, a shelf of the shared library. */
    createShelf: (name: string, shared = false) =>
      post<Shelf>('/shelves', { name, ...(shared ? { shared } : {}) }),
    renameShelf: (id: string, name: string) => patch<Shelf>(`/shelves/${enc(id)}`, { name }),
    deleteShelf: (id: string) => del<OkResponse>(`/shelves/${enc(id)}`),
    addToShelf: (shelfId: string, bookId: string) =>
      post<OkResponse>(`/shelves/${enc(shelfId)}/books`, { bookId }),
    /** All of them or none; at most `SHELF_ADD_MAX`. */
    addManyToShelf: (shelfId: string, bookIds: string[]) =>
      post<OkResponse>(`/shelves/${enc(shelfId)}/books`, { bookIds }),
    removeFromShelf: (shelfId: string, bookId: string) =>
      del<OkResponse>(`/shelves/${enc(shelfId)}/books/${enc(bookId)}`),

    // Editions
    edition: (id: string) => get<Edition>(`/editions/${enc(id)}`),
    // Library model (Additions): uploads, editions, chapter audio, derived content
    upload: uploadFile,
    /** Where to send a file with something else than this client, which can't say how far it is */
    uploadUrl: (name: string) => mediaUrl(`${API_PREFIX}/uploads${qs({ name })}`),
    /** A file in pieces: start it, or go on with it, … */
    startUpload: (body: StartUploadRequest) => post<UploadProgress>('/uploads/start', body),
    /** … send each piece, from where the server is, … */
    uploadPiece: async (id: string, at: number, body: ArrayBuffer, signal?: AbortSignal) =>
      (await send(`/uploads/${enc(id)}${qs({ at })}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body,
        signal,
      })) as UploadProgress,
    /** (or with something else than this client, to here) */
    uploadPieceUrl: (id: string, at: number) =>
      mediaUrl(`${API_PREFIX}/uploads/${enc(id)}${qs({ at })}`),
    uploadProgress: (id: string) => get<UploadProgress>(`/uploads/${enc(id)}`),
    /** … and finish it. From then on it's like one that was sent whole. */
    finishUpload: (id: string) => post<Upload>(`/uploads/${enc(id)}/finish`),
    /** Add uploaded files as a book */
    addBook: (body: NewBookRequest) => post<NewBookResponse>('/books', body),
    addEdition: (bookId: string, body: CreateEditionRequest) =>
      post<Edition>(`/books/${enc(bookId)}/editions`, body),
    /** Move other books into this one: as something that goes with it (the default), or as the same book. */
    moveIntoBook: (bookId: string, body: MoveIntoBookRequest) =>
      post<BookDetail>(`/books/${enc(bookId)}/merge`, body),
    /** Make an edition a book of its own again. Answers with that book. */
    separateEdition: (id: string) => post<BookDetail>(`/editions/${enc(id)}/separate`, {}),
    /**
     * Let everyone on this server see books of one's own, or keep them to oneself again. Here and on the two below,
     * `mark` is the preview's (`previewChange`), so that nothing changes if it's something else by now.
     */
    shareBooks: (bookIds: string[], shared: boolean, mark?: string) =>
      putAgreed<ShareBooksResponse>(
        '/books/sharing',
        { bookIds, shared } satisfies ShareBooksRequest,
        mark,
      ),
    /** Let everyone who sees the book see a file one added to it, or keep that to oneself again. */
    shareEdition: (id: string, shared: boolean, mark?: string) =>
      putAgreed<Edition>(
        `/editions/${enc(id)}/sharing`,
        { shared } satisfies ShareEditionRequest,
        mark,
      ),
    /** Hide a file that someone else shared on one's own book, or show it again. */
    hideEdition: (id: string, hidden: boolean, mark?: string) =>
      putAgreed<Edition>(
        `/editions/${enc(id)}/hiding`,
        { hidden } satisfies HideEditionRequest,
        mark,
      ),
    updateEdition: (id: string, body: PatchEditionRequest) =>
      patch<Edition>(`/editions/${enc(id)}`, body),
    /** What a change would do, without doing it (`effectWords` has the words). */
    previewChange: (body: PreviewRequest) => post<PreviewResponse>('/preview', body),
    /** `mark`: the preview's, so that nothing goes if it's something else by now. */
    removeEdition: (id: string, mark?: string) => del<OkResponse>(`/editions/${enc(id)}`, mark),
    removeReplacedAudio: (id: string, mark?: string) =>
      del<Edition>(`/editions/${enc(id)}/replaced`, mark),
    transcript: (audioEditionId: string) =>
      get<TranscriptResponse>(`/editions/${enc(audioEditionId)}/transcript`),
    derived: (id: string, version?: number) =>
      get<DerivedItemDetail>(`/derived/${enc(id)}`, { version }),
    /** Let everyone who sees the book read a summary or notes of one's own, or keep them to oneself again. */
    shareDerived: (id: string, shared: boolean, mark?: string) =>
      putAgreed<DerivedItemDetail>(
        `/derived/${enc(id)}/sharing`,
        { shared } satisfies ShareEditionRequest,
        mark,
      ),
    /** Hide a summary or notes that someone else shared on one's own book, or show them again. */
    hideDerived: (id: string, hidden: boolean, mark?: string) =>
      putAgreed<DerivedItemDetail>(
        `/derived/${enc(id)}/hiding`,
        { hidden } satisfies HideEditionRequest,
        mark,
      ),
    deleteDerived: (id: string) => del<OkResponse>(`/derived/${enc(id)}`),
    toc: (editionId: string) => get<TocResponse>(`/editions/${enc(editionId)}/toc`),
    audio: (editionId: string) => get<AudioResponse>(`/editions/${enc(editionId)}/audio`),

    // Progress
    progress: (editionId: string) => get<Progress | null>(`/progress/${enc(editionId)}`),
    putProgress: (editionId: string, body: PutProgressRequest) =>
      put<Progress>(`/progress/${enc(editionId)}`, body),

    async bookmarks(tag?: string) {
      const answer = await getWhole<BookmarkList>('/bookmarks', tag, (a) =>
        Array.isArray(a?.items),
      );
      return answer && { tag: answer.tag, bookmarks: answer.body.items };
    },
    putBookmark: (id: string, body: PutBookmarkRequest) =>
      put<Bookmark>(`/bookmarks/${enc(id)}`, body),
    deleteBookmark: (id: string, userId: string) =>
      request<void>('DELETE', `/bookmarks/${enc(id)}`, undefined, { userId }),

    async highlights(tag?: string) {
      const answer = await getWhole<HighlightList>('/highlights', tag, (a) =>
        Array.isArray(a?.items),
      );
      return answer && { tag: answer.tag, highlights: answer.body.items };
    },
    putHighlight: (id: string, body: PutHighlightRequest) =>
      put<Highlight>(`/highlights/${enc(id)}`, body),
    placeHighlight: (id: string, body: PlaceHighlightRequest) =>
      put<Highlight>(`/highlights/${enc(id)}/place`, body),
    deleteHighlight: (id: string, userId: string) =>
      request<void>('DELETE', `/highlights/${enc(id)}`, undefined, { userId }),

    // Search
    search: (query: SearchQuery) => get<SearchResult>('/search', query as Query),

    // Sources and import
    sources: () => get<Source[]>('/sources'),
    addSource: (body: CreateSourceRequest) => post<Source>('/sources', body),
    deleteSource: (id: string) => del<OkResponse>(`/sources/${enc(id)}`),
    browseSources: (path?: string) => get<BrowseResponse>('/sources/browse', { path }),
    scan: (sourceId?: string) => post<ScanResponse>('/sources/scan', sourceId ? { sourceId } : {}),
    needsALook: () => get<NeedsLookResponse>('/needs-a-look'),
    /** `share`: that everyone may see what joins a shared book, which they couldn't see so far */
    resolveNeedsALook: (id: string, action: NeedsLookActionRequest['action']) =>
      post<OkResponse>(`/needs-a-look/${enc(id)}`, { action }),
    jobs: (active?: boolean) => get<JobsResponse>('/jobs', active ? { active: 1 } : undefined),

    // Settings
    settings: () => get<Settings>('/settings'),
    updateSettings: (body: PatchSettingsRequest) => patch<Settings>('/settings', body),

    // Where book files are stored
    storage: () => get<StorageStatus>('/storage'),

    // Backups
    backups: () => get<BackupsResponse>('/backups'),
    backUpNow: () => post<Backup>('/backups'),

    // Connections: access tokens for outside agents
    connections: () => get<ConnectionsResponse>('/connections'),
    accessTokens: () => get<AccessTokensResponse>('/access-tokens'),
    createAccessToken: (body: CreateAccessTokenRequest) =>
      post<CreateAccessTokenResponse>('/access-tokens', body),
    revokeAccessToken: (id: string) => del<OkResponse>(`/access-tokens/${enc(id)}`),
    tokenActivity: () => get<TokenActivityResponse>('/access-tokens/activity'),
    // Ask Carrel: the chat with Carrel's own agent. (LangGraph's client asks for the rest, under /agent/threads.)
    ownAgent: () => get<OwnAgent>('/agent'),
    /** Off, or on with what it may do */
    setOwnAgent: (to: 'off' | TokenScope) =>
      put<OwnAgent>('/agent', to === 'off' ? { on: false } : { on: true, scope: to }),
    chats: () => get<ChatsResponse>('/agent/threads'),
    /** `text`: what could be read of the answer. It stays in the chat. */
    stopChat: (id: string, text: string) =>
      post<OkResponse>(`/agent/threads/${enc(id)}/stop`, { text }),
    deleteChat: (id: string) => del<OkResponse>(`/agent/threads/${enc(id)}`),
    /** An app asking to connect with OAuth (the web app's approval page). */
    oauthRequest: (request: string) => get<OAuthRequestResponse>('/oauth/request', { request }),
    decideOauthRequest: (body: OAuthDecisionRequest) =>
      post<OAuthDecisionResponse>('/oauth/request', body),

    alignment: (audioEditionId: string, ebookEditionId?: string) =>
      get<AlignmentResponse>(`/editions/${enc(audioEditionId)}/alignment`, {
        ebook: ebookEditionId,
      }),

    // Study
    studySummary: () => get<StudySummary>('/study/summary'),
    studyStats: () => get<StudyStats>('/study/stats'),
    decks: () => get<DecksResponse>('/decks'),
    deck: (id: string) => get<DeckResponse>(`/decks/${enc(id)}`),
    createCard: (body: CreateCardRequest) => post<Card>('/cards', body),
    updateCard: (id: string, body: PatchCardRequest) => patch<Card>(`/cards/${enc(id)}`, body),
    deleteCard: (id: string) => del<OkResponse>(`/cards/${enc(id)}`),
    /** For Undo, use `undeleteCard`: it also works when the server can't. (Level 32) */
    restoreCard: (id: string) => post<Card>(`/cards/${enc(id)}/restore`),
    /** Every card with its schedule, to keep a copy (level 35). */
    studyCards: (tag?: string) =>
      getWhole<StudyCards>('/study/cards', tag, (a) => Array.isArray(a?.cards)),
    reviewNext: (deckId?: string) => get<ReviewNextResponse>('/review/next', { deckId }),
    /** To answer cards, use `createCardAnswers`: it makes the ids and knows what to take back. */
    review: (cardId: string, body: ReviewRequest) =>
      post<ReviewResponse>(`/review/${enc(cardId)}`, body),
    undoReview: (body: UndoRequest) => post<UndoResponse>('/review/undo', body),
    // Problem reports (level 30). Only the admin may read, close and delete them.
    reportProblem: (body: NewReportRequest) => post<OkResponse>('/reports', body),
    problemReports: () => get<ProblemReportsResponse>('/reports'),
    setReportDone: (id: string, done: boolean) =>
      patch<OkResponse>(`/reports/${enc(id)}`, { done }),
    deleteReport: (id: string) => del<OkResponse>(`/reports/${enc(id)}`),
    /** It needs the session cookie or `authHeaders`, as `mediaUrl` does. */
    reportScreenshotUrl: (id: string) => mediaUrl(`${API_PREFIX}/reports/${enc(id)}/screenshot`),
    /** The server's API level, as far as it has said so. */
    serverLevel: () => heardLevel,
  };
}

export type CarrelClient = ReturnType<typeof createClient>;

export * from './ask.js';
export * from './heard.js';
export * from './highlights.js';
export * from './overtaken.js';
export * from './share-books.js';
export * from './share-preview.js';
export * from './review.js';
export * from './who-sees.js';
export { forShelf, newlyShared, notAdded, shelve } from './shelving.js';
export { spanFrom } from './read-along.js';
export * from './listening.js';
