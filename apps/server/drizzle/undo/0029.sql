-- Takes migration 0029 back: what people let Ask Carrel spend on audio is forgotten, and running work of that kind stops.
-- An older version of Carrel runs as it is on a database with 0029. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798399797378) THEN
		RAISE EXCEPTION 'Take back the migrations after 0029 first. Nothing was changed.';
	END IF;
END $$;
DROP TABLE audio_allowances;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798399797378;
COMMIT;
