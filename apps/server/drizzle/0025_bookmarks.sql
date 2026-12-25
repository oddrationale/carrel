CREATE TABLE "marks" (
	"user_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"edition_id" uuid NOT NULL,
	"kind" text DEFAULT 'bookmark' NOT NULL,
	"locator" jsonb NOT NULL,
	"fraction" double precision NOT NULL,
	"label" text NOT NULL,
	"name" text,
	"created_at" timestamp with time zone NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	"client_changed_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "marks_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "marks" ADD CONSTRAINT "marks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marks" ADD CONSTRAINT "marks_edition_id_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "marks_edition" ON "marks" USING btree ("edition_id");
