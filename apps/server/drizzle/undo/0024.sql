-- Takes migration 0024 back: the problem reports are lost. Their screenshots stay in the library folder
-- (.carrel-reports) and in the bucket (reports/), where you can delete them. An older version of Carrel runs as it is
-- on a database with 0024. Stop Carrel first.
BEGIN;
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at > 1798204160338) THEN
		RAISE EXCEPTION 'Take back the migrations after 0024 first. Nothing was changed.';
	END IF;
END $$;
DROP TABLE problem_reports;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798204160338;
COMMIT;
