-- Takes migration 0019 back: a shelf of the shared library becomes a private one of whoever made it, or of whoever
-- runs the server when they are gone or removed: what a removed person has is deleted after 30 days, and these
-- shelves are everyone's. No shelf is lost, and none of the books on them. Only needed before taking 0018
-- back: an older version of Carrel runs as it is on a database with 0019, and doesn't show the shared shelves. Stop
-- Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798082125010) THEN
		RAISE EXCEPTION 'Take back the migrations after 0019 first. Nothing was changed.';
	END IF;
END $$;
ALTER TABLE shelves DROP CONSTRAINT shelves_one_library_check;
UPDATE shelves SET user_id = coalesce(
	(SELECT id FROM users WHERE id = made_by AND removed_at IS NULL),
	(SELECT id FROM users WHERE role = 'owner')
) WHERE user_id IS NULL;
ALTER TABLE shelves DROP COLUMN made_by, ALTER COLUMN user_id SET NOT NULL;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798082125010;
COMMIT;
