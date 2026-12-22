/**
 * A runtime profile supplies the parts of the librarian that depend on where it runs. The agent
 * itself (agent.ts) is the same everywhere. The self-hosted profile keeps threads and memory in
 * Carrel's own Postgres, in a schema of their own; another profile, such as LangSmith Managed
 * Agents, would supply its own.
 */
import type { BaseCheckpointSaver, BaseStore } from '@langchain/langgraph-checkpoint';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { PostgresStore } from '@langchain/langgraph-checkpoint-postgres/store';

export interface RuntimeProfile {
  readonly name: string;
  /** Threads: every step is saved, so a conversation goes on after a restart. */
  readonly checkpointer: BaseCheckpointSaver;
  /** Memory: files the agent keeps about each user, routed at /memories/. */
  readonly store: BaseStore;
  /**
   * Whether the agent can run a skill's scripts. Skills with scripts are left out without it.
   */
  readonly canRunScripts: boolean;
  deleteThread(threadId: string): Promise<void>;
  close(): Promise<void>;
}

export const AGENT_SCHEMA = 'agent';

export async function selfHostedProfile(connection: string): Promise<RuntimeProfile> {
  const url = new URL(connection);
  url.searchParams.set('application_name', 'carrel-agent');
  const databaseUrl = url.toString();
  const checkpointer = PostgresSaver.fromConnString(databaseUrl, { schema: AGENT_SCHEMA });
  await checkpointer.setup();
  const store = PostgresStore.fromConnString(databaseUrl, { schema: AGENT_SCHEMA });
  await store.setup();
  return {
    name: 'self-hosted',
    checkpointer,
    store,
    canRunScripts: false,
    deleteThread: (id) => checkpointer.deleteThread(id),
    async close() {
      await checkpointer.end();
      await store.stop();
    },
  };
}
