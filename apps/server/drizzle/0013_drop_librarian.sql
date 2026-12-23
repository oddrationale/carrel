-- What the built-in librarian left behind goes: its chats, its setting on books and what its agent
-- remembered. Each may be missing (the agent made its own schema, and only where it ran). Everything is
-- named, without CASCADE, so nothing else can go with it.
DROP TABLE IF EXISTS "chat_messages";--> statement-breakpoint
DROP TABLE IF EXISTS "chats";--> statement-breakpoint
ALTER TABLE "books" DROP COLUMN IF EXISTS "spoiler_protection";--> statement-breakpoint
DROP TABLE IF EXISTS "agent"."checkpoint_writes", "agent"."checkpoint_blobs", "agent"."checkpoints", "agent"."checkpoint_migrations", "agent"."store", "agent"."store_migrations";--> statement-breakpoint
DROP FUNCTION IF EXISTS "agent"."update_updated_at_column"();--> statement-breakpoint
DO $$ BEGIN
	DROP SCHEMA IF EXISTS "agent";
EXCEPTION WHEN dependent_objects_still_exist THEN
	RAISE NOTICE 'The schema "agent" holds something that is not Carrel''s, so it stays.';
END $$;
