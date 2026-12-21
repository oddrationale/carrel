/** How to connect an agent to this server, the same words and commands on web and Android. */

export type AgentId = 'claude' | 'codex';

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
