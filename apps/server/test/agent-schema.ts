/** The schema the built-in librarian's agent made for itself (LangGraph's tables), as servers from then have it. */
export const AGENT_SCHEMA_SQL = `
  create schema agent;
  create table agent.checkpoint_migrations (v integer primary key);
  create table agent.checkpoints (thread_id text, checkpoint_id text, checkpoint jsonb, primary key (thread_id, checkpoint_id));
  create table agent.checkpoint_blobs (thread_id text, channel text, version text, blob bytea, primary key (thread_id, channel, version));
  create table agent.checkpoint_writes (thread_id text, checkpoint_id text, idx integer, blob bytea, primary key (thread_id, checkpoint_id, idx));
  create table agent.store_migrations (v integer primary key);
  create table agent.store (namespace_path text, key text, value jsonb, updated_at timestamptz, primary key (namespace_path, key));
  create function agent.update_updated_at_column() returns trigger language plpgsql as
    $f$ begin new.updated_at = now(); return new; end $f$;
  create trigger update_store_updated_at before update on agent.store
    for each row execute function agent.update_updated_at_column();
  insert into agent.checkpoint_migrations values (0), (1);
  insert into agent.store_migrations values (0);
`;
