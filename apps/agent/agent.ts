import { ChatAnthropic } from '@langchain/anthropic';
import { defineDeepAgent } from 'managed-deepagents';
import { cacheForAnHour } from './cache';
import { goOnAfterChanges } from './thinking';

/**
 * Claude through the LangSmith LLM Gateway, where the monthly spending limit is set. The address is written here, not
 * left to a variable: without it the calls would go around the limit. LangSmith sets the key where the agent runs.
 */
export const model = new ChatAnthropic({
  model: 'claude-opus-5-6',
  anthropicApiUrl: 'https://gateway.smith.langchain.com/anthropic',
  apiKey: process.env.LANGSMITH_API_KEY ?? 'set where the agent runs',
  maxTokens: 8000,
});

export const middleware = [...cacheForAnHour, goOnAfterChanges];

/** Chats belong to this name: with another one, people's chats are gone. */
export const agent = defineDeepAgent({ name: 'carrel', model, middleware });
