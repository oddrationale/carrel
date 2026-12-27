CREATE TABLE "audio_allowances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_id" uuid NOT NULL,
	"edition_id" uuid NOT NULL,
	"work" text NOT NULL,
	"mark" text NOT NULL,
	"chat_id" uuid,
	"opened_at" timestamp with time zone,
	"agreed" integer NOT NULL,
	"spent" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audio_allowances_mark_unique" UNIQUE("mark"),
	CONSTRAINT "audio_allowances_spent" CHECK ("audio_allowances"."spent" between 0 and "audio_allowances"."agreed")
);
--> statement-breakpoint
ALTER TABLE "audio_allowances" ADD CONSTRAINT "audio_allowances_token_id_access_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."access_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audio_allowances" ADD CONSTRAINT "audio_allowances_edition_id_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audio_allowances_chat_idx" ON "audio_allowances" USING btree ("chat_id");