CREATE TABLE "oauth_clients" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" jsonb NOT NULL,
	"secret_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD COLUMN "replaced" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "oauth_tokens" SET "replaced" = true WHERE "kind" = 'refresh' AND "used_at" IS NOT NULL;
