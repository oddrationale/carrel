-- Takes migration 0023 back: answers to cards lose their ids, and what was only noted about answers that never arrived
-- is forgotten. Every answer and every schedule stays as it is. Only needed before taking 0022 back: an older version
-- of Carrel runs as it is on a database with 0023, and its Undo takes back the right answer there. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798123373624) THEN
		RAISE EXCEPTION 'Take back the migrations after 0023 first. Nothing was changed.';
	END IF;
END $$;
DELETE FROM card_reviews WHERE kind = 'void' AND voids_id IS NULL;
ALTER TABLE card_reviews DROP COLUMN answer_id, DROP COLUMN named, DROP COLUMN replaced;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798123373624;
COMMIT;
