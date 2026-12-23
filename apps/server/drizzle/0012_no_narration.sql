-- What is left of the narration Carrel used to do itself goes. The audiobooks it made stay: what they
-- show (voice, model) moves into their provenance, which already holds the cost.
UPDATE "editions" SET "provenance" = '{"madeBy": "librarian"}'::jsonb || coalesce("provenance", '{}'::jsonb) || "narration"
	WHERE jsonb_typeof("narration") = 'object';--> statement-breakpoint
DELETE FROM "jobs" WHERE "kind" = 'narration';--> statement-breakpoint
-- Settings nothing reads any more, with the provider key that was saved for narration.
DELETE FROM "settings" WHERE "key" IN ('openrouterKey', 'aiEnabled', 'monthlyLimitUsd', 'librarianName', 'librarianOn', 'librarianModel');--> statement-breakpoint
DROP TABLE "ai_usage" CASCADE;--> statement-breakpoint
ALTER TABLE "editions" DROP COLUMN "narration";--> statement-breakpoint
ALTER TABLE "jobs" DROP COLUMN "spent_usd";--> statement-breakpoint
ALTER TABLE "jobs" DROP COLUMN "ceiling_usd";--> statement-breakpoint
ALTER TABLE "jobs" DROP COLUMN "minutes_left";--> statement-breakpoint
ALTER TABLE "jobs" DROP COLUMN "pause_reason";--> statement-breakpoint
ALTER TABLE "jobs" DROP COLUMN "suggested_ceiling_usd";--> statement-breakpoint
ALTER TABLE "jobs" DROP COLUMN "cancel_requested";
