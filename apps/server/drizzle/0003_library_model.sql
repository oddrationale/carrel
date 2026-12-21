CREATE TABLE "derived_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sources" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"reaches" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "derived_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"provenance" jsonb NOT NULL,
	"format" text NOT NULL,
	"body" text,
	"rel_path" text,
	"mime" text,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "preferred_ebook_id" uuid;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "preferred_audiobook_id" uuid;--> statement-breakpoint
ALTER TABLE "editions" ADD COLUMN "provenance" jsonb;--> statement-breakpoint
ALTER TABLE "editions" ADD COLUMN "source_edition_id" uuid;--> statement-breakpoint
ALTER TABLE "editions" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "provenance" jsonb;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "chapters" jsonb;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "replaced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "text_segments" ADD COLUMN "start_ms" bigint;--> statement-breakpoint
ALTER TABLE "text_segments" ADD COLUMN "derived_version_id" uuid;--> statement-breakpoint
ALTER TABLE "derived_items" ADD CONSTRAINT "derived_items_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "derived_versions" ADD CONSTRAINT "derived_versions_item_id_derived_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."derived_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "derived_items_book_idx" ON "derived_items" USING btree ("book_id","kind");--> statement-breakpoint
CREATE INDEX "derived_items_sources_idx" ON "derived_items" USING gin ("sources");--> statement-breakpoint
CREATE UNIQUE INDEX "derived_versions_item_idx" ON "derived_versions" USING btree ("item_id","version");--> statement-breakpoint
ALTER TABLE "books" ADD CONSTRAINT "books_preferred_ebook_id_editions_id_fk" FOREIGN KEY ("preferred_ebook_id") REFERENCES "public"."editions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "books" ADD CONSTRAINT "books_preferred_audiobook_id_editions_id_fk" FOREIGN KEY ("preferred_audiobook_id") REFERENCES "public"."editions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editions" ADD CONSTRAINT "editions_source_edition_id_editions_id_fk" FOREIGN KEY ("source_edition_id") REFERENCES "public"."editions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_segments" ADD CONSTRAINT "text_segments_derived_version_id_derived_versions_id_fk" FOREIGN KEY ("derived_version_id") REFERENCES "public"."derived_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Provenance for existing editions: Carrel's narrations were made by its AI narrator; the rest were imported.
UPDATE "editions" e SET
  "provenance" = jsonb_strip_nulls(jsonb_build_object(
    'madeBy', 'librarian', 'service', 'openrouter',
    'provider', e."narration"->>'provider', 'model', e."narration"->>'model',
    'voice', e."narration"->>'voice', 'voiceName', e."narration"->>'voiceName',
    'costUsd', (SELECT j."spent_usd" FROM "jobs" j WHERE j."kind" = 'narration' AND j."payload"->>'editionId' = e."id"::text LIMIT 1))),
  "source_edition_id" = (SELECT ce."ebook_edition_id" FROM "jobs" j JOIN "cost_estimates" ce ON ce."job_id" = j."id"
    JOIN "editions" src ON src."id" = ce."ebook_edition_id"
    WHERE j."kind" = 'narration' AND j."payload"->>'editionId' = e."id"::text LIMIT 1)
WHERE e."narration" IS NOT NULL;--> statement-breakpoint
UPDATE "editions" SET "provenance" = '{"madeBy":"import"}'::jsonb WHERE "provenance" IS NULL;--> statement-breakpoint
-- Read-along alignments become derived content (kind read_along), one item per audiobook–ebook pair.
INSERT INTO "derived_items" ("id", "book_id", "kind", "title", "scope", "sources", "created_at", "updated_at")
SELECT a."id", e."book_id", 'read_along', 'Read-along', jsonb_build_object('editionId', a."audio_edition_id"),
  ARRAY[a."audio_edition_id", a."ebook_edition_id"], a."created_at", a."created_at"
FROM "alignments" a JOIN "editions" e ON e."id" = a."audio_edition_id";--> statement-breakpoint
INSERT INTO "derived_versions" ("item_id", "version", "provenance", "format", "body", "mime", "size_bytes", "meta", "created_at")
SELECT x."id", 1, x."provenance", 'json', x."body", 'application/json', octet_length(x."body"),
  jsonb_build_object('granularity', x."granularity", 'coverage', x."coverage", 'spans', x."spans"), x."created_at"
FROM (
  SELECT a."id", a."granularity", a."coverage", a."created_at",
    coalesce(e."provenance", '{"madeBy":"librarian"}'::jsonb) AS "provenance",
    (SELECT count(*) FROM "alignment_spans" s WHERE s."alignment_id" = a."id")::int AS "spans",
    json_build_object('granularity', a."granularity", 'coverage', a."coverage", 'spans',
      coalesce((SELECT json_agg(json_strip_nulls(json_build_object('href', s."href", 'para', s."para", 'start', s."start_char",
        'end', s."end_char", 'startMs', s."start_ms", 'endMs', s."end_ms")) ORDER BY s."seq")
        FROM "alignment_spans" s WHERE s."alignment_id" = a."id"), '[]'::json))::text AS "body"
  FROM "alignments" a JOIN "editions" e ON e."id" = a."audio_edition_id"
) x;--> statement-breakpoint
DROP TABLE "alignment_spans" CASCADE;--> statement-breakpoint
DROP TABLE "alignments" CASCADE;
