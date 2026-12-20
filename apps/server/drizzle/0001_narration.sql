CREATE TABLE "ai_usage" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"job_id" uuid,
	"model" text NOT NULL,
	"characters" integer DEFAULT 0 NOT NULL,
	"cost_usd" double precision NOT NULL,
	"cost_source" text DEFAULT 'computed' NOT NULL,
	"generation_id" text
);
--> statement-breakpoint
CREATE TABLE "alignment_spans" (
	"alignment_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"href" text NOT NULL,
	"para" integer NOT NULL,
	"start_char" integer,
	"end_char" integer,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	CONSTRAINT "alignment_spans_alignment_id_seq_pk" PRIMARY KEY("alignment_id","seq")
);
--> statement-breakpoint
CREATE TABLE "alignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"audio_edition_id" uuid NOT NULL,
	"ebook_edition_id" uuid NOT NULL,
	"granularity" text NOT NULL,
	"coverage" real NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cost_estimates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"book_id" uuid NOT NULL,
	"ebook_edition_id" uuid NOT NULL,
	"model" text NOT NULL,
	"voice" text NOT NULL,
	"characters" integer NOT NULL,
	"chapters" integer NOT NULL,
	"cost_usd" double precision NOT NULL,
	"ceiling_usd" double precision NOT NULL,
	"minutes" integer NOT NULL,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "narration_chunks" (
	"job_id" uuid NOT NULL,
	"chapter" integer NOT NULL,
	"chunk" integer NOT NULL,
	"file" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"characters" integer NOT NULL,
	"cost_usd" double precision NOT NULL,
	"spans" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "narration_chunks_job_id_chapter_chunk_pk" PRIMARY KEY("job_id","chapter","chunk")
);
--> statement-breakpoint
CREATE TABLE "narration_scripts" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"script" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "editions" ADD COLUMN "narration" jsonb;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "book_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "estimate_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "spent_usd" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "ceiling_usd" double precision;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "minutes_left" real;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "pause_reason" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "suggested_ceiling_usd" double precision;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "cancel_requested" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alignment_spans" ADD CONSTRAINT "alignment_spans_alignment_id_alignments_id_fk" FOREIGN KEY ("alignment_id") REFERENCES "public"."alignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alignments" ADD CONSTRAINT "alignments_audio_edition_id_editions_id_fk" FOREIGN KEY ("audio_edition_id") REFERENCES "public"."editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alignments" ADD CONSTRAINT "alignments_ebook_edition_id_editions_id_fk" FOREIGN KEY ("ebook_edition_id") REFERENCES "public"."editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_estimates" ADD CONSTRAINT "cost_estimates_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cost_estimates" ADD CONSTRAINT "cost_estimates_ebook_edition_id_editions_id_fk" FOREIGN KEY ("ebook_edition_id") REFERENCES "public"."editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "narration_chunks" ADD CONSTRAINT "narration_chunks_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "narration_scripts" ADD CONSTRAINT "narration_scripts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_usage_at_idx" ON "ai_usage" USING btree ("at");--> statement-breakpoint
CREATE INDEX "ai_usage_job_idx" ON "ai_usage" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "alignments_pair_idx" ON "alignments" USING btree ("audio_edition_id","ebook_edition_id");--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_book_idx" ON "jobs" USING btree ("book_id");