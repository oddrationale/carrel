ALTER TABLE "books" ADD COLUMN "access_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "editions" ADD COLUMN "access_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Goes up here and not in the code, so that nothing that changes who sees something can leave it out.
CREATE FUNCTION next_access() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.access_version := OLD.access_version + 1;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER next_access BEFORE UPDATE ON books FOR EACH ROW
  WHEN ((OLD.owner_id, OLD.shared_at, OLD.deleted_at) IS DISTINCT FROM (NEW.owner_id, NEW.shared_at, NEW.deleted_at))
  EXECUTE FUNCTION next_access();
--> statement-breakpoint
CREATE TRIGGER next_access BEFORE UPDATE ON editions FOR EACH ROW
  WHEN ((OLD.book_id, OLD.added_by, OLD.shared_at, OLD.hidden_at) IS DISTINCT FROM (NEW.book_id, NEW.added_by, NEW.shared_at, NEW.hidden_at))
  EXECUTE FUNCTION next_access();
