ALTER TABLE "shelves" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shelves" ADD COLUMN "made_by" uuid;--> statement-breakpoint
ALTER TABLE "shelves" ADD CONSTRAINT "shelves_made_by_users_id_fk" FOREIGN KEY ("made_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shelves" ADD CONSTRAINT "shelves_one_library_check" CHECK ("shelves"."user_id" is null or "shelves"."made_by" is null);