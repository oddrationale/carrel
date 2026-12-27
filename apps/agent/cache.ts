import { anthropicPromptCachingMiddleware, createMiddleware, SystemMessage } from 'langchain';

/**
 * Keeps what the model has read for an hour instead of five minutes. A question now and then while reading comes after
 * a few minutes, and would pay for the whole chat again.
 *
 * Both take the place of Deep Agents' own by name. The second marks the end of the instructions, so that a new chat finds
 * those too; Anthropic refuses an hour that comes after five minutes, so it has to change with the first.
 */
export const cacheForAnHour = [
  anthropicPromptCachingMiddleware({ ttl: '1h', minMessagesToCache: 1 }),
  createMiddleware({
    name: 'CacheBreakpointMiddleware',
    wrapModelCall: (request, handler) => {
      const { content } = request.systemMessage;
      const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
      const last = blocks.at(-1);
      if (!last) return handler(request);
      const marked = { ...last, cache_control: { type: 'ephemeral', ttl: '1h' } };
      return handler({
        ...request,
        systemMessage: new SystemMessage({ content: [...blocks.slice(0, -1), marked] }),
      });
    },
  }),
];
