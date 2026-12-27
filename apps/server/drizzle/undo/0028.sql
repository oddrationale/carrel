-- Takes migration 0028 back: Ask Carrel is off for everyone, and its access token is revoked. (An older version would
-- show it as any other token.) An older version of Carrel runs as it is on a database with 0028. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798339616455) THEN
		RAISE EXCEPTION 'Take back the migrations after 0028 first. Nothing was changed.';
	END IF;
END $$;
DELETE FROM access_tokens WHERE own_agent;
ALTER TABLE access_tokens DROP COLUMN own_agent;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798339616455;
COMMIT;
