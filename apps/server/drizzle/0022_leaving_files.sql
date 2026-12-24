CREATE TABLE "removed_files" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"book_id" uuid,
	"folder" text NOT NULL,
	"path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "editions" ADD COLUMN "handed_down" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "removed_files" ADD CONSTRAINT "removed_files_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Versions that remove accounts but lack this column handed files on without marking them. Account removal first
-- shipped on 23 December 2026 and takes 30 days, so nothing was handed on before 22 January 2027. A server that skipped
-- updates past that day can't tell such a file from a hidden one of the book owner's own: it keeps every hidden file
-- that is old enough to be one.
UPDATE "editions" SET "handed_down" = true
WHERE now() >= '2027-01-22' AND "added_by" IS NULL AND "hidden_at" IS NOT NULL
  AND "created_at" < now() - interval '30 days';
