import { ChatAnthropic } from '@langchain/anthropic';
import { getConfig } from '@langchain/langgraph';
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
  // The same client serves everyone. Read the current run at the last step, including retries,
  // summaries and subagents. Backend auth sets mda_user_id from the server's x-mda-user-id.
  clientOptions: {
    fetch: async (url, init) => {
      const person: unknown = getConfig()?.configurable?.langgraph_auth_user?.mda_user_id;
      if (
        typeof person !== 'string' ||
        !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(person)
      ) {
        // A missing header would charge a shared budget. A 400 stops the SDK retrying.
        return Response.json(
          { error: { type: 'invalid_request_error', message: 'Missing chat user.' } },
          { status: 400 },
        );
      }
      const headers = new Headers(init?.headers);
      headers.set('X-Gateway-Carrel-Person', person);
      return fetch(url, { ...init, headers });
    },
  },
});

export const middleware = [...cacheForAnHour, goOnAfterChanges];

/** Chats belong to this name: with another one, people's chats are gone. */
export const agent = defineDeepAgent({ name: 'carrel', model, middleware });
