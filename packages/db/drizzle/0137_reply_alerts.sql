-- Whether a reply still wants a push, and when one announced it (SPEC §6.7).
--
-- The "Daily digest" setting was stored and never read.  A digest needs to know
-- which replies are waiting for the day's one alert and when the last alert went
-- out; both are here, so any instance of the server can send it, and only once.
--
-- Replies from before this migration want no push: their alerts were sent.
ALTER TABLE "reply_notifications" ADD COLUMN IF NOT EXISTS "alert_wanted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "reply_notifications" ADD COLUMN IF NOT EXISTS "alerted_at" timestamp (3) with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reply_notifications_waiting_idx"
  ON "reply_notifications" ("recipient_user_id")
  WHERE "alert_wanted" AND "alerted_at" IS NULL AND "read_at" IS NULL;
