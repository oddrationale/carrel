ALTER TABLE "sign_in_codes" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "sign_in_codes" ADD COLUMN "request_hash" text;--> statement-breakpoint
ALTER TABLE "sign_in_codes" ADD COLUMN "short_hash" text;--> statement-breakpoint
ALTER TABLE "sign_in_codes" ADD COLUMN "tries" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_used_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "sign_in_codes_request_idx" ON "sign_in_codes" USING btree ("request_hash");