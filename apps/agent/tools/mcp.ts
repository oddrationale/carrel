import { connections, defineMcp } from 'managed-deepagents';
import { hasAudio } from '../audio';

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
      // (Carrel offers paid audio work only to an agent with a key for it.)
      url: `${process.env.CARREL_URL}/mcp${hasAudio ? '?audio=1' : ''}`,
      connection: connections.get('carrel', { type: 'user' }),
    },
  },
});
