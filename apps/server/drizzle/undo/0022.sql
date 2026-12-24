-- Takes migration 0022 back: forgets which files were handed down by someone who left, and which deleted files are
-- still to be cleared from the disk (those stay there). Nothing people made is lost. Only needed before taking 0021
-- back: an older version of Carrel runs as it is on a database with 0022. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798121320568) THEN
		RAISE EXCEPTION 'Take back the migrations after 0022 first. Nothing was changed.';
	END IF;
END $$;
DROP TABLE removed_files;
ALTER TABLE editions DROP COLUMN handed_down;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798121320568;
COMMIT;
