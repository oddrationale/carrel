-- Carrel's own narration job is gone. Narrated editions, their read-along data and the spending
-- history (ai_usage, jobs.spent_usd) stay.
UPDATE "jobs" SET "status" = 'cancelled', "finished_at" = now(), "pause_reason" = NULL, "suggested_ceiling_usd" = NULL, "minutes_left" = NULL
WHERE "kind" = 'narration' AND "status" IN ('queued', 'running', 'paused');--> statement-breakpoint
DROP SCHEMA IF EXISTS "langgraph" CASCADE;--> statement-breakpoint
DROP TABLE "cost_estimates" CASCADE;--> statement-breakpoint
DROP TABLE "narration_chunks" CASCADE;--> statement-breakpoint
DROP TABLE "narration_scripts" CASCADE;--> statement-breakpoint
ALTER TABLE "jobs" DROP COLUMN "estimate_id";