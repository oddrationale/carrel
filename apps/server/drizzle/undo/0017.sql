-- Takes migration 0017 back: mailed codes that weren't used go, and with them which addresses were confirmed and
-- whether passwords were turned off. Only needed before taking 0016 back: an older version of Carrel runs as it is
-- on a database with 0017, and takes passwords again. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798034137978) THEN
		RAISE EXCEPTION 'Run undo/0018.sql first. Nothing was changed.';
	END IF;
END $$;
DELETE FROM sign_in_codes WHERE kind <> 'recovery';
DROP INDEX sign_in_codes_request_idx;
ALTER TABLE sign_in_codes DROP COLUMN email, DROP COLUMN request_hash, DROP COLUMN short_hash, DROP COLUMN tries;
ALTER TABLE users DROP COLUMN email_confirmed_at, DROP COLUMN email_used_at;
DELETE FROM settings WHERE key = 'passwords';
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798034137978;
COMMIT;
