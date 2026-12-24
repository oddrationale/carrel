-- Takes migration 0020 back: how often who sees a book or an edition changed isn't counted any more. Nothing people
-- have is lost. Only needed before taking 0019 back: an older version of Carrel runs as it is on a database with 0020.
-- Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798096553191) THEN
		RAISE EXCEPTION 'Take back the migrations after 0020 first. Nothing was changed.';
	END IF;
END $$;
DROP TRIGGER next_access ON books;
DROP TRIGGER next_access ON editions;
DROP FUNCTION next_access();
ALTER TABLE books DROP COLUMN access_version;
ALTER TABLE editions DROP COLUMN access_version;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798096553191;
COMMIT;
