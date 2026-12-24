-- Takes migration 0018 back: invitations and codes for other devices that weren't used go, and with them who was
-- told about a sign-in link. It refuses while someone is removed, because an older version of Carrel would let
-- them in again: bring them back first, or wait until they are gone. Only needed before taking 0017 back. An
-- older version still has the database check on new sessions until this file runs. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798045276295) THEN
		RAISE EXCEPTION 'Run undo/0019.sql first. Nothing was changed.';
	END IF;
	IF EXISTS (SELECT 1 FROM users WHERE removed_at IS NOT NULL) THEN
		RAISE EXCEPTION 'Someone is removed and not yet gone. Bring them back first (Settings, People). Nothing was changed.';
	END IF;
END $$;
DELETE FROM sign_in_codes WHERE kind IN ('device', 'invitation', 'invited');
ALTER TABLE sign_in_codes DROP COLUMN name, DROP COLUMN mailed, DROP COLUMN session_id;
ALTER TABLE source_files DROP COLUMN removed_for;
ALTER TABLE sessions DROP COLUMN proven_at, DROP COLUMN help_seen_at;
DROP TRIGGER active_person ON sessions;
DROP FUNCTION require_active_person();
ALTER TABLE users DROP COLUMN deleting_at;
ALTER TABLE users DROP CONSTRAINT users_owner_stays_check, DROP COLUMN removed_at, DROP COLUMN helped_at;
DROP TABLE removed_folders;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798045276295;
COMMIT;
