/** How to connect an agent to this server, the same words and commands on web and Android. */

export type AgentId = 'claude' | 'codex' | 'claude-app' | 'chatgpt';

export interface SetupStep {
  text: string;
  code?: string;
}

export interface AgentSetup {
  id: AgentId;
  name: string;
  steps: SetupStep[];
}

export const TOKEN_PLACEHOLDER = 'YOUR_TOKEN';

/** Apps that sign in with OAuth: no token, just the address. */
export function appSetups(mcpUrl: string): AgentSetup[] {
  const after = 'Sign in to Carrel if asked, then choose what it can do and allow it.';
  return [
    {
      id: 'claude-app',
      name: 'Claude',
      steps: [
        {
          text: 'On claude.ai, open Customize, Connectors, and add a custom connector with this address:',
          code: mcpUrl,
        },
        { text: `Then choose Connect. ${after} It also works in Claude’s desktop and phone apps.` },
      ],
    },
    {
      id: 'chatgpt',
      name: 'ChatGPT',
      steps: [
        {
          text: 'On chatgpt.com, open Plugins, choose the plus, then “Add custom MCP server”, with this address and OAuth as the sign-in:',
          code: mcpUrl,
        },
        { text: `${after} Not every ChatGPT plan offers custom servers.` },
      ],
    },
  ];
}

/** Agents that run on a computer and use an access token. */
export function agentSetups(mcpUrl: string, token: string = TOKEN_PLACEHOLDER): AgentSetup[] {
  return [
    {
      id: 'claude',
      name: 'Claude Code',
      steps: [
        {
          text: 'Run this in a terminal:',
          code: `claude mcp add --scope user --transport http carrel ${mcpUrl} --header "Authorization: Bearer ${token}"`,
        },
        { text: 'Then ask it something, like “Make flashcards for the chapter I just finished.”' },
      ],
    },
    {
      id: 'codex',
      name: 'Codex',
      steps: [
        {
          text: 'Codex reads the token from your environment. Add this line to your shell’s startup file, such as ~/.bashrc or ~/.zshrc, and open a new terminal:',
          code: `export CARREL_TOKEN="${token}"`,
        },
        {
          text: 'Then run this:',
          code: `codex mcp add carrel --url ${mcpUrl} --bearer-token-env-var CARREL_TOKEN`,
        },
      ],
    },
  ];
}

export const scopeLabel = (scope: 'read' | 'write') =>
  scope === 'write' ? 'Read and write' : 'Read only';

/** What each choice lets an agent do, for the token form and the approval page. */
export const scopeDetail = (scope: 'read' | 'write') =>
  scope === 'write'
    ? 'Look things up, and add flashcards, notes, shelves and audio. It can’t delete books, change settings or make tokens.'
    : 'Look things up in your books, notes, shelves and cards.';
