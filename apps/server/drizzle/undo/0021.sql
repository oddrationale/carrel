-- Takes migration 0021 back: who shares which summaries and notes is forgotten, and the older version shows each to
-- its maker alone. Nothing people made is lost. Only needed before taking 0020 back: an older version of Carrel runs
-- as it is on a database with 0021. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798109773844) THEN
		RAISE EXCEPTION 'Take back the migrations after 0021 first. Nothing was changed.';
	END IF;
END $$;
DROP TRIGGER next_access ON derived_items;
UPDATE derived_items SET shared_at = NULL;
ALTER TABLE derived_items DROP COLUMN hidden_at, DROP COLUMN access_version;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798109773844;
COMMIT;
