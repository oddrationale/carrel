-- Takes migration 0016 back: unused one-time codes go, and nothing else. Only needed before taking 0015 back: an
-- older version of Carrel runs as it is on a database with 0016. Stop Carrel first.
BEGIN;
DROP TABLE sign_in_codes;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798026570271;
COMMIT;
