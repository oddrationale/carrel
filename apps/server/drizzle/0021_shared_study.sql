ALTER TABLE "derived_items" ADD COLUMN "hidden_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "derived_items" ADD COLUMN "access_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Nothing anyone made is shared unless they say so from here on. For a short while before 0.13 summaries and notes
-- could be marked as shared, which did nothing since; such a mark mustn't start to count now.
UPDATE "derived_items" SET "shared_at" = NULL WHERE "shared_at" IS NOT NULL;--> statement-breakpoint
CREATE TRIGGER next_access BEFORE UPDATE ON derived_items FOR EACH ROW
  WHEN ((OLD.book_id, OLD.owner_id, OLD.shared_at, OLD.hidden_at) IS DISTINCT FROM (NEW.book_id, NEW.owner_id, NEW.shared_at, NEW.hidden_at))
  EXECUTE FUNCTION next_access();
