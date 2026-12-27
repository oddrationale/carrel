import { AIMessage, createMiddleware, type BaseMessage } from 'langchain';

/** On the first answer that was written without the reasoning before it */
const STARTS_HERE = 'carrel_thinking_starts_here';

function withoutThinking(messages: BaseMessage[]): BaseMessage[] {
  return messages.flatMap((m) => {
    if (!AIMessage.isInstance(m) || !Array.isArray(m.content)) return m;
    const content = m.content.filter((c) => !/^(redacted_)?thinking$/.test(c.type));
    if (content.length === m.content.length) return m;
    // (Anthropic refuses a message with nothing in it: one that was cut off while thinking.)
    if (!content.length && !m.tool_calls?.length) return [];
    const { id, tool_calls = [], additional_kwargs, response_metadata } = m;
    return new AIMessage({ id, content, tool_calls, additional_kwargs, response_metadata });
  });
}

/**
 * Claude's reasoning in a chat counts only with the same instructions, tools and messages before it. After a switch of
 * Read only and Full access, or another version of this agent, Anthropic refuses the whole chat, also when it is asked
 * again. Then the chat goes on without the reasoning so far. From there on new reasoning counts, so the old stays out.
 * https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/fix-bound-to-a-different-conversation
 */
export const goOnAfterChanges = createMiddleware({
  name: 'GoOnAfterChanges',
  wrapModelCall: async (request, handler) => {
    const { messages } = request;
    const start = Math.max(
      messages.findLastIndex((m) => m.additional_kwargs[STARTS_HERE]),
      0,
    );
    const valid = [...withoutThinking(messages.slice(0, start)), ...messages.slice(start)];
    try {
      return await handler({ ...request, messages: valid });
    } catch (e) {
      // (Anthropic says to look for these words: the error has no code of its own.)
      if (!String(e).includes('bound to a different conversation')) throw e;
      const answer = await handler({ ...request, messages: withoutThinking(messages) });
      answer.additional_kwargs[STARTS_HERE] = true;
      return answer;
    }
  },
});
