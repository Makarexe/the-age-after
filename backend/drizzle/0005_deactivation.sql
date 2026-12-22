ALTER TYPE "public"."user_status" ADD VALUE 'deactivated';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "reactivation_requested_at" timestamp with time zone;--> statement-breakpoint
-- Seed from live login tokens (kept 30 days), so admins see who was around recently right away.
UPDATE "users" SET "last_seen_at" = (SELECT max("created_at") FROM "access_tokens" WHERE "access_tokens"."user_id" = "users"."id" AND "client_token" <> 'admin-panel');
