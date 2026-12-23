-- The library gets owners. Everything in it goes to the first account, and nobody else sees it. The old
-- columns and settings stay for now, unused: books.preferred_ebook_id, books.preferred_audiobook_id, and
-- "newCardsPerDay" and "theme" in settings. All of this happens or none of it does.

-- 1. Without an account there is nobody to give it to. (A new, empty server has none, and that's fine.)
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM "users") AND (
		EXISTS (SELECT 1 FROM "books") OR EXISTS (SELECT 1 FROM "shelves")
		OR EXISTS (SELECT 1 FROM "needs_look") OR EXISTS (SELECT 1 FROM "sources")
	) THEN
		RAISE EXCEPTION 'This library has books, shelves or source folders but no account, so Carrel can''t tell whose they are. Nothing was changed. Restore a backup that has an account in it, then start Carrel again.';
	END IF;
END $$;--> statement-breakpoint

-- 2. The first account runs the server, as before. Now it says so.
ALTER TABLE "users" ADD COLUMN "role" text DEFAULT 'member' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_check" CHECK ("users"."role" in ('owner', 'member'));--> statement-breakpoint
UPDATE "users" SET "role" = 'owner' WHERE "id" = (SELECT "id" FROM "users" ORDER BY "created_at", "id" LIMIT 1);--> statement-breakpoint
CREATE UNIQUE INDEX "users_owner_idx" ON "users" USING btree ("role") WHERE "users"."role" = 'owner';--> statement-breakpoint

-- 3. Room for whose everything is.
ALTER TABLE "books" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "books" ADD COLUMN "shared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "editions" ADD COLUMN "added_by" uuid;--> statement-breakpoint
ALTER TABLE "editions" ADD COLUMN "shared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "editions" ADD COLUMN "hidden_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "progress" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "shelves" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "needs_look" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "user_id" uuid;--> statement-breakpoint
CREATE TABLE "user_books" (
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"preferred_ebook_id" uuid,
	"preferred_audiobook_id" uuid,
	CONSTRAINT "user_books_user_id_book_id_pk" PRIMARY KEY("user_id","book_id")
);--> statement-breakpoint
CREATE TABLE "user_settings" (
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_settings_user_id_key_pk" PRIMARY KEY("user_id","key")
);--> statement-breakpoint

-- 4. All of it is the first account's. Editions came with their books, so none was added by someone else,
-- and nothing is shared.
UPDATE "books" SET "owner_id" = (SELECT "id" FROM "users" WHERE "role" = 'owner');--> statement-breakpoint
UPDATE "progress" SET "user_id" = (SELECT "id" FROM "users" WHERE "role" = 'owner');--> statement-breakpoint
UPDATE "shelves" SET "user_id" = (SELECT "id" FROM "users" WHERE "role" = 'owner');--> statement-breakpoint
UPDATE "needs_look" SET "user_id" = (SELECT "id" FROM "users" WHERE "role" = 'owner');--> statement-breakpoint
UPDATE "sources" SET "user_id" = (SELECT "id" FROM "users" WHERE "role" = 'owner');--> statement-breakpoint

-- 5. Which ebook and audiobook open, and the two personal settings, are copied to where each person has their own.
INSERT INTO "user_books" ("user_id", "book_id", "preferred_ebook_id", "preferred_audiobook_id")
	SELECT "owner_id", "id", "preferred_ebook_id", "preferred_audiobook_id" FROM "books"
	WHERE "preferred_ebook_id" IS NOT NULL OR "preferred_audiobook_id" IS NOT NULL;--> statement-breakpoint
INSERT INTO "user_settings" ("user_id", "key", "value", "updated_at")
	SELECT u."id", s."key", s."value", s."updated_at" FROM "settings" s, "users" u
	WHERE u."role" = 'owner' AND s."key" IN ('newCardsPerDay', 'theme');--> statement-breakpoint

-- 6. From here on nothing can be without an owner, and each person has one place per edition.
ALTER TABLE "books" ALTER COLUMN "owner_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "progress" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "shelves" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "needs_look" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "sources" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "progress" DROP CONSTRAINT "progress_pkey";--> statement-breakpoint
ALTER TABLE "progress" ADD CONSTRAINT "progress_user_id_edition_id_pk" PRIMARY KEY("user_id","edition_id");--> statement-breakpoint
ALTER TABLE "books" ADD CONSTRAINT "books_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editions" ADD CONSTRAINT "editions_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progress" ADD CONSTRAINT "progress_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shelves" ADD CONSTRAINT "shelves_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "needs_look" ADD CONSTRAINT "needs_look_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_books" ADD CONSTRAINT "user_books_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_books" ADD CONSTRAINT "user_books_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_books" ADD CONSTRAINT "user_books_preferred_ebook_id_editions_id_fk" FOREIGN KEY ("preferred_ebook_id") REFERENCES "public"."editions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_books" ADD CONSTRAINT "user_books_preferred_audiobook_id_editions_id_fk" FOREIGN KEY ("preferred_audiobook_id") REFERENCES "public"."editions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- 7. To find one person's things, and what is shared, without reading everyone's.
CREATE INDEX "books_owner_idx" ON "books" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "books_shared_idx" ON "books" USING btree ("shared_at") WHERE "books"."shared_at" is not null;--> statement-breakpoint
CREATE INDEX "editions_added_by_idx" ON "editions" USING btree ("added_by") WHERE "editions"."added_by" is not null;--> statement-breakpoint
CREATE INDEX "progress_edition_idx" ON "progress" USING btree ("edition_id");--> statement-breakpoint
CREATE INDEX "progress_recent_idx" ON "progress" USING btree ("user_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "shelves_user_idx" ON "shelves" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "needs_look_user_idx" ON "needs_look" USING btree ("user_id") WHERE "needs_look"."status" = 'open';--> statement-breakpoint
CREATE INDEX "user_books_book_idx" ON "user_books" USING btree ("book_id");
