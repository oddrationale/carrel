-- Every answer to a card gets an id, so that it can be sent again and taken back by name. The answers there are get one
-- each, and nothing else about them changes. Schedules aren't touched. An answer that arrives after later ones also
-- notes what it replaced (`replaced`), so that taking it back puts exactly that back.
ALTER TABLE "card_reviews" ADD COLUMN "answer_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "card_reviews" ADD COLUMN "named" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "card_reviews" ADD COLUMN "replaced" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "card_reviews_answer_idx" ON "card_reviews" USING btree ("user_id","answer_id");
