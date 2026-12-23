/**
 * Typed fetch client for the Carrel API. Works in browsers and React Native (uses global fetch only).
 */
import type {
  AiSpending,
  AlignmentResponse,
  Job,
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
  BrowseResponse,
  Card,
  CreateCardRequest,
  CreateSourceRequest,
  DeckResponse,
  DecksResponse,
  Edition,
  JobsResponse,
  LibraryHome,
  LoginRequest,
  MeResponse,
  NeedsLookActionRequest,
  NeedsLookResponse,
  OkResponse,
  PatchBookRequest,
  PatchCardRequest,
  PatchSettingsRequest,
  Progress,
  PutProgressRequest,
  Rating,
  ReviewNextResponse,
  ReviewResponse,
  ScanResponse,
  SearchQuery,
  SearchResult,
  Settings,
  SetupRequest,
  Shelf,
  ShelvesResponse,
  Source,
  StorageStatus,
  StatusResponse,
  StudyStats,
  StudySummary,
  TocResponse,
  UndoResponse,
  CoverSize,
  AddSegmentsRequest,
  CreateDerivedRequest,
  CreateEditionRequest,
  MoveIntoBookRequest,
  DerivedItem,
  DerivedItemDetail,
  DerivedListResponse,
  NewDerivedVersionRequest,
  PatchDerivedRequest,
  PatchEditionRequest,
  PutAlignmentRequest,
  PutTranscriptRequest,
  TranscriptResponse,
  Upload,
  AccessTokensResponse,
  ConnectionsResponse,
  CreateAccessTokenRequest,
  CreateAccessTokenResponse,
  OAuthDecisionRequest,
  OAuthDecisionResponse,
  OAuthRequestResponse,
  TokenActivityResponse,
  Chat,
  ChatDetail,
  ChatsQuery,
  ChatsResponse,
  Citation,
  LibrarianMemory,
  LibrarianModelsResponse,
  LibrarianSettings,
  RunChatRequest,
} from '@carrel/shared';

export type * from '@carrel/shared';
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
  agentSetups,
  appSetups,
  scopeDetail,
  scopeLabel,
  TOKEN_PLACEHOLDER,
  CITE_SCHEME,
  chatSuggestions,
  chatToResume,
  groupChats,
  hideOpenLink,
  modelPrice,
  shownSteps,
  shortTitle,
  quotesIn,
  readOnFrom,
} from '@carrel/shared';
export { ChatSession, type ChatState } from './chat.js';
export type { MdBlock, MdInline } from '@carrel/shared';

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
  /** A fetch that gives the body as it arrives, for the librarian's replies (React Native: expo/fetch). */
  streamFetch?: typeof fetch;
  /** Called on any 401 response, e.g. to send the user to sign-in. */
  onUnauthorized?: (err: ApiError) => void;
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

export function createClient(opts: ClientOptions) {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const doFetch: typeof fetch = opts.fetch ?? ((...args) => globalThis.fetch(...args));

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: Query,
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const token = opts.getToken?.();
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload: string | undefined;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let res: Response;
    try {
      res = await doFetch(`${base}${API_PREFIX}${path}${qs(query)}`, {
        method,
        headers,
        body: payload,
        credentials: opts.credentials ?? 'include',
      });
    } catch (e) {
      throw new ApiError(0, 'network_error', e instanceof Error ? e.message : 'Network error', e);
    }
    const text = await res.text();
    let data: unknown = undefined;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      const err =
        data && typeof data === 'object' && 'error' in data && (data as { error?: unknown }).error
          ? (data as { error: { code?: string; message?: string } }).error
          : undefined;
      const apiErr = new ApiError(
        res.status,
        err?.code ?? `http_${res.status}`,
        err?.message ?? (res.statusText || `Request failed (${res.status})`),
        data,
      );
      if (res.status === 401) opts.onUnauthorized?.(apiErr);
      throw apiErr;
    }
    return data as T;
  }

  const get = <T>(path: string, query?: Query) => request<T>('GET', path, undefined, query);
  const post = <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {});
  const put = <T>(path: string, body: unknown) => request<T>('PUT', path, body);
  const patch = <T>(path: string, body: unknown) => request<T>('PATCH', path, body);
  const del = <T>(path: string) => request<T>('DELETE', path);

  /** A request answered with server-sent events, returned as soon as it starts. */
  async function events(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    const token = opts.getToken?.();
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await (opts.streamFetch ?? doFetch)(`${base}${API_PREFIX}${path}`, {
        method,
        headers,
        credentials: opts.credentials ?? 'include',
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (e) {
      throw new ApiError(0, 'network_error', e instanceof Error ? e.message : 'Network error', e);
    }
    if (res.ok) return res;
    const data = (await res.json().catch(() => undefined)) as
      | { error?: { code?: string; message?: string } }
      | undefined;
    const err = new ApiError(
      res.status,
      data?.error?.code ?? `http_${res.status}`,
      data?.error?.message ?? `Request failed (${res.status})`,
      data,
    );
    if (res.status === 401) opts.onUnauthorized?.(err);
    throw err;
  }

  /** POST /uploads with the file as the raw body. */
  async function uploadFile(name: string, body: Blob | ArrayBuffer | Uint8Array): Promise<Upload> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/octet-stream',
    };
    const token = opts.getToken?.();
    if (token) headers.Authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await doFetch(`${base}${API_PREFIX}/uploads${qs({ name })}`, {
        method: 'POST',
        headers,
        body: body as BodyInit,
        credentials: opts.credentials ?? 'include',
      });
    } catch (e) {
      throw new ApiError(0, 'network_error', e instanceof Error ? e.message : 'Network error', e);
    }
    const data = (await res.json().catch(() => undefined)) as
      | (Upload & { error?: { code?: string; message?: string } })
      | undefined;
    if (!res.ok) {
      const apiErr = new ApiError(
        res.status,
        data?.error?.code ?? `http_${res.status}`,
        data?.error?.message ?? `Upload failed (${res.status})`,
        data,
      );
      if (res.status === 401) opts.onUnauthorized?.(apiErr);
      throw apiErr;
    }
    return data as Upload;
  }

  /**
   * Absolute URL for media (files, covers, reader). Appends ?t=<token> when a token is set, so it
   * works from <audio>, <img>, WebView and expo-audio without headers.
   */
  function mediaUrl(path: string): string {
    const abs = /^https?:\/\//.test(path)
      ? path
      : `${base}${path.startsWith('/') ? '' : '/'}${path}`;
    const token = opts.getToken?.();
    if (!token) return abs;
    return `${abs}${abs.includes('?') ? '&' : '?'}t=${enc(token)}`;
  }

  /** URL for the SSE stream (use with EventSource). */
  function eventsUrl(): string {
    return mediaUrl(`${API_PREFIX}/events`);
  }

  return {
    baseUrl: base,
    request,
    mediaUrl,
    eventsUrl,
    coverUrl: (bookId: string, size?: CoverSize) =>
      mediaUrl(`${API_PREFIX}/books/${enc(bookId)}/cover${size ? `?size=${size}` : ''}`),
    fileUrl: (fileId: string) => mediaUrl(`${API_PREFIX}/files/${enc(fileId)}`),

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

    // Library
    libraryHome: () => get<LibraryHome>('/library/home'),
    books: (query?: BooksQuery) => get<BooksResponse>('/books', query as Query),
    book: (id: string) => get<BookDetail>(`/books/${enc(id)}`),
    updateBook: (id: string, body: PatchBookRequest) =>
      patch<BookDetail>(`/books/${enc(id)}`, body),
    /** Moves the book to the trash (servers before data safety deleted it at once). */
    deleteBook: (id: string) => del<OkResponse>(`/books/${enc(id)}`),
    trash: () => get<TrashResponse>('/trash'),
    restoreBook: (id: string) => post<OkResponse>(`/trash/${enc(id)}/restore`),
    deleteFromTrash: (id: string) => del<OkResponse>(`/trash/${enc(id)}`),
    emptyTrash: () => del<EmptyTrashResponse>('/trash'),
    authors: () => get<AuthorsResponse>('/authors'),
    shelves: () => get<ShelvesResponse>('/shelves'),
    createShelf: (name: string) => post<Shelf>('/shelves', { name }),
    renameShelf: (id: string, name: string) => patch<Shelf>(`/shelves/${enc(id)}`, { name }),
    deleteShelf: (id: string) => del<OkResponse>(`/shelves/${enc(id)}`),
    addToShelf: (shelfId: string, bookId: string) =>
      post<OkResponse>(`/shelves/${enc(shelfId)}/books`, { bookId }),
    removeFromShelf: (shelfId: string, bookId: string) =>
      del<OkResponse>(`/shelves/${enc(shelfId)}/books/${enc(bookId)}`),

    // Editions
    edition: (id: string) => get<Edition>(`/editions/${enc(id)}`),
    // Library model (Additions): uploads, editions, chapter audio, derived content
    upload: uploadFile,
    addEdition: (bookId: string, body: CreateEditionRequest) =>
      post<Edition>(`/books/${enc(bookId)}/editions`, body),
    /** Move other books into this one: as something that goes with it (the default), or as the same book. */
    moveIntoBook: (bookId: string, body: MoveIntoBookRequest) =>
      post<BookDetail>(`/books/${enc(bookId)}/merge`, body),
    /** Make an edition a book of its own again. Answers with that book. */
    separateEdition: (id: string) => post<BookDetail>(`/editions/${enc(id)}/separate`, {}),
    updateEdition: (id: string, body: PatchEditionRequest) =>
      patch<Edition>(`/editions/${enc(id)}`, body),
    removeEdition: (id: string) => del<OkResponse>(`/editions/${enc(id)}`),
    addSegments: (id: string, body: AddSegmentsRequest) =>
      post<Edition>(`/editions/${enc(id)}/segments`, body),
    removeReplacedAudio: (id: string) => del<Edition>(`/editions/${enc(id)}/replaced`),
    putAlignment: (audioEditionId: string, body: PutAlignmentRequest) =>
      put<DerivedItem>(`/editions/${enc(audioEditionId)}/alignment`, body),
    putTranscript: (audioEditionId: string, body: PutTranscriptRequest) =>
      put<DerivedItem>(`/editions/${enc(audioEditionId)}/transcript`, body),
    transcript: (audioEditionId: string) =>
      get<TranscriptResponse>(`/editions/${enc(audioEditionId)}/transcript`),
    derivedList: (bookId: string, kind?: string) =>
      get<DerivedListResponse>(`/books/${enc(bookId)}/derived`, { kind }),
    derived: (id: string, version?: number) =>
      get<DerivedItemDetail>(`/derived/${enc(id)}`, { version }),
    createDerived: (bookId: string, body: CreateDerivedRequest) =>
      post<DerivedItemDetail>(`/books/${enc(bookId)}/derived`, body),
    addDerivedVersion: (id: string, body: NewDerivedVersionRequest) =>
      post<DerivedItemDetail>(`/derived/${enc(id)}/versions`, body),
    updateDerived: (id: string, body: PatchDerivedRequest) =>
      patch<DerivedItemDetail>(`/derived/${enc(id)}`, body),
    deleteDerived: (id: string) => del<OkResponse>(`/derived/${enc(id)}`),
    deleteDerivedVersion: (id: string, version: number) =>
      del<DerivedItemDetail>(`/derived/${enc(id)}/versions/${version}`),
    toc: (editionId: string) => get<TocResponse>(`/editions/${enc(editionId)}/toc`),
    audio: (editionId: string) => get<AudioResponse>(`/editions/${enc(editionId)}/audio`),

    // Progress
    progress: (editionId: string) => get<Progress | null>(`/progress/${enc(editionId)}`),
    putProgress: (editionId: string, body: PutProgressRequest) =>
      put<Progress>(`/progress/${enc(editionId)}`, body),

    // Search
    search: (query: SearchQuery) => get<SearchResult>('/search', query as Query),

    // Sources and import
    sources: () => get<Source[]>('/sources'),
    addSource: (body: CreateSourceRequest) => post<Source>('/sources', body),
    deleteSource: (id: string) => del<OkResponse>(`/sources/${enc(id)}`),
    browseSources: (path?: string) => get<BrowseResponse>('/sources/browse', { path }),
    scan: (sourceId?: string) => post<ScanResponse>('/sources/scan', sourceId ? { sourceId } : {}),
    needsALook: () => get<NeedsLookResponse>('/needs-a-look'),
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
    /** An app asking to connect with OAuth (the web app's approval page). */
    oauthRequest: (request: string) => get<OAuthRequestResponse>('/oauth/request', { request }),
    decideOauthRequest: (body: OAuthDecisionRequest) =>
      post<OAuthDecisionResponse>('/oauth/request', body),
    /** A zip of the skill folders, for agents that load skills from disk. */
    skillsUrl: () => mediaUrl(`${API_PREFIX}/skills.zip`),

    // The librarian
    saveLibrarianKey: (key: string) => put<LibrarianSettings>('/librarian/key', { key }),
    deleteLibrarianKey: () => del<LibrarianSettings>('/librarian/key'),
    librarianModels: () => get<LibrarianModelsResponse>('/librarian/models'),
    librarianMemory: () => get<LibrarianMemory>('/librarian/memory'),
    clearLibrarianMemory: () => del<OkResponse>('/librarian/memory'),
    /** Where a citation points; `quotes` are words quoted beside it, to underline there. */
    citation: (code: string, quotes: string[] = []) =>
      get<Citation>(
        `/librarian/citations/${enc(code)}${quotes.length ? `?${quotes.map((q) => `quote=${enc(q)}`).join('&')}` : ''}`,
      ),
    chats: (query?: ChatsQuery) => get<ChatsResponse>('/chats', query as Query),
    createChat: (bookId?: string) => post<ChatDetail>('/chats', bookId ? { bookId } : {}),
    chat: (id: string) => get<ChatDetail>(`/chats/${enc(id)}`),
    renameChat: (id: string, title: string) => patch<Chat>(`/chats/${enc(id)}`, { title }),
    deleteChat: (id: string) => del<OkResponse>(`/chats/${enc(id)}`),
    stopChat: (id: string) => post<OkResponse>(`/chats/${enc(id)}/stop`),
    runChat: (id: string, body: RunChatRequest, signal?: AbortSignal) =>
      events('POST', `/chats/${enc(id)}/runs`, body, signal),
    followChat: (id: string, signal?: AbortSignal) =>
      events('GET', `/chats/${enc(id)}/stream`, undefined, signal),

    // Left from Carrel's own narration: what it cost, and removing a saved key
    spending: () => get<AiSpending>('/ai/spending'),
    deleteAiKey: () => del<OkResponse>('/ai/key'),

    cancelJob: (jobId: string) => post<Job>(`/jobs/${enc(jobId)}/cancel`),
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
    reviewNext: (deckId?: string) => get<ReviewNextResponse>('/review/next', { deckId }),
    review: (cardId: string, rating: Rating, durationMs: number, deckId?: string) =>
      post<ReviewResponse>(`/review/${enc(cardId)}`, {
        rating,
        durationMs,
        ...(deckId ? { deckId } : {}),
      }),
    undoReview: () => post<UndoResponse>('/review/undo'),
  };
}

export type CarrelClient = ReturnType<typeof createClient>;
