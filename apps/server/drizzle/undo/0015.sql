-- Takes migration 0015 back, for going back to the version of Carrel before it without losing the reviews done
-- since: stop Carrel, make a backup, run this with psql, and start the older version. It only works while everyone's
-- cards and notes are on their own books and nobody shares any; otherwise it stops and changes nothing.
-- Take later migrations back first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798020581681) THEN
		RAISE EXCEPTION 'Run undo/0016.sql first. Nothing was changed.';
	END IF;
	IF EXISTS (SELECT 1 FROM decks d JOIN books b ON b.id = d.book_id WHERE d.owner_id <> b.owner_id)
		OR EXISTS (SELECT 1 FROM derived_items i JOIN books b ON b.id = i.book_id WHERE i.owner_id <> b.owner_id)
		OR EXISTS (SELECT 1 FROM card_states s JOIN cards c ON c.id = s.card_id JOIN decks d ON d.id = c.deck_id WHERE s.user_id <> d.owner_id)
		OR EXISTS (SELECT 1 FROM card_reviews r JOIN cards c ON c.id = r.card_id JOIN decks d ON d.id = c.deck_id WHERE r.user_id <> d.owner_id)
	THEN
		RAISE EXCEPTION 'Someone has cards or notes on another person''s book, and the older version would mix them up. Nothing was changed.';
	END IF;
END $$;
UPDATE cards c SET suspended = s.suspended, state = s.state, due = s.due, stability = s.stability, difficulty = s.difficulty,
	scheduled_days = s.scheduled_days, learning_steps = s.learning_steps, reps = s.reps, lapses = s.lapses, last_review = s.last_review
	FROM card_states s WHERE s.card_id = c.id;
DROP TABLE card_states;
ALTER TABLE decks DROP COLUMN owner_id, DROP COLUMN shared_at, ADD CONSTRAINT decks_book_id_unique UNIQUE (book_id);
ALTER TABLE card_reviews DROP COLUMN user_id;
ALTER TABLE derived_items DROP COLUMN owner_id, DROP COLUMN shared_at;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798020581681;
COMMIT;
