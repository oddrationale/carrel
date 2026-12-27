import { connections, defineMcp } from 'managed-deepagents';

/**
 * The library, through Carrel's MCP server. Each person's calls carry their own access token: Carrel makes it and stores
 * it at LangSmith as that person's secret. The model never sees it, and somebody without one gets no tools.
 */
export const mcp = defineMcp({
  // Carrel's texts and skills call the tools by their own names.
  prefixToolNameWithServerName: false,
  servers: {
    carrel: {
      transport: 'http',
      url: `${process.env.CARREL_URL}/mcp`,
      connection: connections.get('carrel', { type: 'user' }),
    },
  },
});
