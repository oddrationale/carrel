-- Takes migration 0025 back: bookmarks and their deletion markers are lost. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798239990812) THEN
		RAISE EXCEPTION 'Take back the migrations after 0025 first. Nothing was changed.';
	END IF;
END $$;
DROP TABLE marks;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798239990812;
COMMIT;
