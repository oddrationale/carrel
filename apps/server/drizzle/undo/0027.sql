-- Takes migration 0027 back: apps that registered themselves, such as Gemini, have to be connected again. An older
-- version of Carrel runs as it is on a database with 0027. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798334522968) THEN
		RAISE EXCEPTION 'Take back the migrations after 0027 first. Nothing was changed.';
	END IF;
END $$;
ALTER TABLE oauth_tokens DROP COLUMN replaced;
DROP TABLE oauth_clients;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798334522968;
COMMIT;
