CREATE TABLE "removed_files" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"book_id" uuid,
	"folder" text NOT NULL,
	"path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "editions" ADD COLUMN "handed_down" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "removed_files" ADD CONSTRAINT "removed_files_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE set null ON UPDATE no action;