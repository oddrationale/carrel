/** The words for connecting an agent to this server, the same on web and Android. */

/** Under the MCP address. `signIn`: agents can sign in with OAuth (needs an https address). */
export const connectHint = (signIn: boolean) =>
  signIn
    ? 'Add it to Claude, ChatGPT or another agent as an MCP server.'
    : 'Add it to an agent as an MCP server, with an access token.';

/** How a connection gets in: the app signed in, or it uses a token the owner made. */
export const connectedBy = (kind: 'token' | 'app' | undefined) =>
  kind === 'app' ? 'OAuth' : 'Access token';

/** `write` is called Full access: the person's agent can do what they can do with their books in the app. */
export const scopeLabel = (scope: 'read' | 'write') =>
  scope === 'write' ? 'Full access' : 'Read only';

/** What Full access adds, for the token form and the approval page: people decide by it. */
export const FULL_ACCESS = 'Can change, delete and share your library.';

/** Over the lines that some of the Recent changes keep after the first (TokenActivityItem.summary): what they list. */
export const detailsLabel = (tool: string) =>
  tool === 'delete_shelf' ? 'What was on it' : 'Which books';
