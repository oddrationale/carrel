-- Decks, cards, reviews and notes get owners: whoever has the book they are from. Each person gets their own
-- schedule per card (card_states). Every card's schedule is copied there as it is, and no review is changed but
-- for saying whose it is. The schedule's old columns on cards stay for now, unused. All of this happens or none
-- of it does.

-- 1. Room for whose everything is.
CREATE TABLE "card_states" (
	"user_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"suspended" boolean DEFAULT false NOT NULL,
	"state" smallint DEFAULT 0 NOT NULL,
	"due" timestamp with time zone NOT NULL,
	"stability" double precision DEFAULT 0 NOT NULL,
	"difficulty" double precision DEFAULT 0 NOT NULL,
	"scheduled_days" integer DEFAULT 0 NOT NULL,
	"learning_steps" integer DEFAULT 0 NOT NULL,
	"reps" integer DEFAULT 0 NOT NULL,
	"lapses" integer DEFAULT 0 NOT NULL,
	"last_review" timestamp with time zone,
	CONSTRAINT "card_states_user_id_card_id_pk" PRIMARY KEY("user_id","card_id")
);
--> statement-breakpoint
ALTER TABLE "decks" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "decks" ADD COLUMN "shared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "card_reviews" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "derived_items" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "derived_items" ADD COLUMN "shared_at" timestamp with time zone;--> statement-breakpoint

-- 2. All of it is the book owner's, who was the only one who could see it, and none of it is shared.
UPDATE "decks" d SET "owner_id" = b."owner_id" FROM "books" b WHERE b."id" = d."book_id";--> statement-breakpoint
UPDATE "derived_items" i SET "owner_id" = b."owner_id" FROM "books" b WHERE b."id" = i."book_id";--> statement-breakpoint
UPDATE "card_reviews" r SET "user_id" = d."owner_id" FROM "cards" c JOIN "decks" d ON d."id" = c."deck_id" WHERE c."id" = r."card_id";--> statement-breakpoint

-- 3. Every card's schedule, new and suspended cards too.
INSERT INTO "card_states" ("user_id", "card_id", "suspended", "state", "due", "stability", "difficulty", "scheduled_days",
		"learning_steps", "reps", "lapses", "last_review")
	SELECT d."owner_id", c."id", c."suspended", c."state", c."due", c."stability", c."difficulty", c."scheduled_days",
		c."learning_steps", c."reps", c."lapses", c."last_review"
	FROM "cards" c JOIN "decks" d ON d."id" = c."deck_id";--> statement-breakpoint

-- 4. A review history can't be made again, so look before going on.
DO $$ BEGIN
	IF (SELECT count(*) FROM "cards") <> (SELECT count(*) FROM "card_states") OR EXISTS (
		SELECT "id", "suspended", "state", "due", "stability", "difficulty", "scheduled_days", "learning_steps", "reps", "lapses", "last_review" FROM "cards"
		EXCEPT
		SELECT "card_id", "suspended", "state", "due", "stability", "difficulty", "scheduled_days", "learning_steps", "reps", "lapses", "last_review" FROM "card_states"
	) THEN
		RAISE EXCEPTION 'Not every flashcard''s schedule could be copied. Nothing was changed. Go back to the version of Carrel you had, and please report this.';
	END IF;
END $$;--> statement-breakpoint

-- 5. From here on nothing can be without an owner, and each person has one deck per book.
ALTER TABLE "decks" ALTER COLUMN "owner_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "card_reviews" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "derived_items" ALTER COLUMN "owner_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "decks" DROP CONSTRAINT "decks_book_id_unique";--> statement-breakpoint
ALTER TABLE "decks" ADD CONSTRAINT "decks_book_id_owner_id_unique" UNIQUE("book_id","owner_id");--> statement-breakpoint
ALTER TABLE "decks" ADD CONSTRAINT "decks_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "derived_items" ADD CONSTRAINT "derived_items_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_reviews" ADD CONSTRAINT "card_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_states" ADD CONSTRAINT "card_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_states" ADD CONSTRAINT "card_states_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- 6. To find one person's things without reading everyone's.
CREATE INDEX "decks_owner_idx" ON "decks" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "derived_items_owner_idx" ON "derived_items" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "card_reviews_user_idx" ON "card_reviews" USING btree ("user_id","reviewed_at");--> statement-breakpoint
CREATE INDEX "card_states_card_idx" ON "card_states" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX "card_states_due_idx" ON "card_states" USING btree ("user_id","due") WHERE not "card_states"."suspended";
