/** The words for connecting an agent to this server, the same on web and Android. */

/** Under the MCP address. `signIn`: agents can sign in with OAuth (needs an https address). */
export const connectHint = (signIn: boolean) =>
  signIn
    ? 'Add this address to Claude, ChatGPT, Claude Code or Codex as an MCP server. You’ll be asked to sign in here and choose what it can do.'
    : 'Add this address to an agent as an MCP server, with an access token. Signing in instead needs an https address.';

/** How a connection gets in: the app signed in, or it uses a token the owner made. */
export const connectedBy = (kind: 'token' | 'app' | undefined) =>
  kind === 'app' ? 'OAuth' : 'Access token';

export const scopeLabel = (scope: 'read' | 'write') =>
  scope === 'write' ? 'Read and write' : 'Read only';

/** What each choice lets an agent do, for the token form and the approval page. */
export const scopeDetail = (scope: 'read' | 'write') =>
  scope === 'write'
    ? 'Look things up, and add flashcards, notes, shelves and audio. It can’t delete books, change settings or make tokens.'
    : 'Look things up in your books, notes, shelves and cards.';
