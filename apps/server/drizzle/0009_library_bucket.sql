CREATE TABLE "removed_objects" (
	"key" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "object_key" text;--> statement-breakpoint
CREATE FUNCTION files_forget_object() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO removed_objects (key) VALUES (OLD.object_key) ON CONFLICT DO NOTHING;
	RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER files_forget_object AFTER DELETE ON "files" FOR EACH ROW WHEN (OLD.object_key IS NOT NULL) EXECUTE FUNCTION files_forget_object();
