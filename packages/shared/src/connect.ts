/** The words for connecting an agent to this server, the same on web and Android. */

/** Under the MCP address. `signIn`: agents can sign in with OAuth (needs an https address). */
export const connectHint = (signIn: boolean) =>
  signIn
    ? 'Add this address to Claude, ChatGPT, Claude Code or Codex as an MCP server. You’ll be asked to sign in here and choose what it can do.'
    : 'Add this address to an agent as an MCP server, with an access token. Signing in instead needs an https address.';

/** How a connection gets in: the app signed in, or it uses a token the owner made. */
export const connectedBy = (kind: 'token' | 'app' | undefined) =>
  kind === 'app' ? 'OAuth' : 'Access token';

/** `write` is called Full access: the person's agent can do what they can do in the app. */
export const scopeLabel = (scope: 'read' | 'write') =>
  scope === 'write' ? 'Full access' : 'Read only';

/**
 * What each choice lets an agent do, for the token form and the approval page. People decide by these words, so they
 * change before a tool for agents can do more. Each part is on a line of its own. `runsServer`: whoever reads them runs
 * this server.
 */
export const scopeDetail = (scope: 'read' | 'write', runsServer: boolean) =>
  scope === 'write'
    ? [
        'Do what you can do in the app: look things up, add, change and delete books, notes and cards, share books, and change settings.',
        runsServer && 'You run this server, so also remove people and change its source folders.',
        'It’s told to ask you before it deletes or shares something. It can’t invite people, connect other agents or change how you sign in.',
      ]
        .filter(Boolean)
        .join('\n')
    : 'Look things up in your books, notes, shelves and cards. It can’t change anything.';

/** Over the lines that some of the Recent changes keep after the first (TokenActivityItem.summary): what they list. */
export const detailsLabel = (tool: string) =>
  tool === 'delete_shelf'
    ? 'What was on it'
    : tool === 'delete_cards'
      ? 'What was on them'
      : 'Which books';
