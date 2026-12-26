-- Takes migration 0026 back: highlights and their deletion markers are lost. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798324167093) THEN
		RAISE EXCEPTION 'Take back the migrations after 0026 first. Nothing was changed.';
	END IF;
END $$;
DELETE FROM marks WHERE kind = 'highlight';
ALTER TABLE marks DROP COLUMN text, DROP COLUMN before, DROP COLUMN after,
	DROP COLUMN color, DROP COLUMN note, DROP COLUMN highlight_sync;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798324167093;
COMMIT;
