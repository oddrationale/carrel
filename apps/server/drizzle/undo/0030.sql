-- Takes migration 0030 back. Stop Carrel first. Members lose Ask Carrel access and audio allowances.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798401680615) THEN
		RAISE EXCEPTION 'Take back the migrations after 0030 first. Nothing was changed.';
	END IF;
END $$;
DELETE FROM access_tokens t USING users u WHERE t.user_id = u.id AND t.own_agent AND u.role = 'member';
ALTER TABLE users DROP COLUMN ask_carrel_allowed;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798401680615;
COMMIT;
