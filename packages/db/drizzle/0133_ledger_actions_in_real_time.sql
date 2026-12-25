-- Everybody sees a ledger action as it runs, and L1 can take it back until it is
-- final (OP.1b).  Licio reads final events only, so nothing it stores is undone.

-- 1. The entry the ledger gave an accepted action.
ALTER TABLE "knomosis"."knomosis_action_record" ADD COLUMN "ledger_seq" bigint;--> statement-breakpoint

-- 2. An action is sent, accepted, and then final or failed.  An accepted one that
--    the ledger could still undo was `settled`; one in doubt is sent again, which
--    its nonce makes safe.  The event that says it is final may lie behind the
--    cursor already, so the ledger's events are read again from the first one,
--    which changes nothing that they were applied to.  What was stored of an entry
--    that L1 could take back goes too: the final events write it again.
DELETE FROM "knomosis"."knomosis_receipt" WHERE "action_record_id" IN (SELECT "action_record_id" FROM "knomosis"."knomosis_action_record" WHERE "submission_state"::text IN ('accepted', 'settled', 'challenged', 'frozen'));--> statement-breakpoint
DELETE FROM "knomosis"."on_chain_event" WHERE "event_id" IN (SELECT "indexed_event_ref" FROM "knomosis"."knomosis_action_record" WHERE "submission_state"::text IN ('accepted', 'settled', 'challenged', 'frozen'));--> statement-breakpoint
UPDATE "knomosis"."knomosis_action_record" SET "indexed_event_ref" = NULL, "reconciliation_state" = 'pending' WHERE "submission_state"::text IN ('accepted', 'settled', 'challenged', 'frozen');--> statement-breakpoint
DELETE FROM "knomosis"."knomosis_gateway_cursor" WHERE "deployment_id" IN (SELECT "deployment_id" FROM "knomosis"."knomosis_action_record" WHERE "submission_state"::text IN ('accepted', 'settled', 'challenged', 'frozen'));--> statement-breakpoint
DROP INDEX "knomosis"."knomosis_action_intent_uq";--> statement-breakpoint
DROP INDEX "knomosis"."knomosis_action_ledger_nonce_uq";--> statement-breakpoint
DROP INDEX "knomosis"."knomosis_action_state_idx";--> statement-breakpoint
ALTER TYPE "knomosis"."knomosis_submission_state" RENAME TO "knomosis_submission_state_old";--> statement-breakpoint
CREATE TYPE "knomosis"."knomosis_submission_state" AS ENUM('reserving', 'submitted', 'accepted', 'finalized', 'failed');--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_action_record" ALTER COLUMN "submission_state" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_action_record" ALTER COLUMN "submission_state" TYPE "knomosis"."knomosis_submission_state" USING (CASE "submission_state"::text WHEN 'settled' THEN 'submitted' WHEN 'challenged' THEN 'submitted' WHEN 'frozen' THEN 'submitted' WHEN 'accepted' THEN 'submitted' WHEN 'reverted' THEN 'failed' ELSE "submission_state"::text END)::"knomosis"."knomosis_submission_state";--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_action_record" ALTER COLUMN "submission_state" SET DEFAULT 'submitted';--> statement-breakpoint
DROP TYPE "knomosis"."knomosis_submission_state_old";--> statement-breakpoint
CREATE UNIQUE INDEX "knomosis_action_intent_uq" ON "knomosis"."knomosis_action_record" ("payment_intent_id") WHERE "payment_intent_id" IS NOT NULL AND "submission_state" <> 'failed';--> statement-breakpoint
CREATE UNIQUE INDEX "knomosis_action_ledger_nonce_uq" ON "knomosis"."knomosis_action_record" ("deployment_id",("signed_action" #>> '{ledger,message,signer}'),("signed_action" #>> '{ledger,message,nonce}')) WHERE "submission_state" <> 'failed';--> statement-breakpoint
CREATE INDEX "knomosis_action_state_idx" ON "knomosis"."knomosis_action_record" ("submission_state","deployment_id");--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_action_record" ADD CONSTRAINT "knomosis_action_ledger_seq_check" CHECK ("submission_state" <> 'accepted' OR "ledger_seq" IS NOT NULL);--> statement-breakpoint

-- 3. The same for a payment, which is `pending` until its action is final.
DROP INDEX "knomosis"."payment_intent_state_idx";--> statement-breakpoint
ALTER TYPE "knomosis"."payment_execution_state" RENAME TO "payment_execution_state_old";--> statement-breakpoint
CREATE TYPE "knomosis"."payment_execution_state" AS ENUM('created', 'preflighted', 'quoted', 'signed', 'submitted', 'pending', 'finalized', 'disputed', 'abandoned', 'failed');--> statement-breakpoint
ALTER TABLE "knomosis"."payment_intent" ALTER COLUMN "execution_state" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "knomosis"."payment_intent" ALTER COLUMN "execution_state" TYPE "knomosis"."payment_execution_state" USING (CASE "execution_state"::text WHEN 'confirmed' THEN 'pending' WHEN 'reorged' THEN 'failed' WHEN 'reverted' THEN 'failed' ELSE "execution_state"::text END)::"knomosis"."payment_execution_state";--> statement-breakpoint
ALTER TABLE "knomosis"."payment_intent" ALTER COLUMN "execution_state" SET DEFAULT 'created';--> statement-breakpoint
DROP TYPE "knomosis"."payment_execution_state_old";--> statement-breakpoint
CREATE INDEX "payment_intent_state_idx" ON "knomosis"."payment_intent" ("execution_state","expires_at");--> statement-breakpoint

-- 4. A stored event is final.
ALTER TABLE "knomosis"."on_chain_event" DROP COLUMN "reorg_state";--> statement-breakpoint
ALTER TABLE "knomosis"."on_chain_event" DROP COLUMN "reorg_detected_at";--> statement-breakpoint
DROP TYPE "knomosis"."knomosis_reorg_state";--> statement-breakpoint

-- 5. The gateway has every final event since the first one, so no range of them
--    can be lost.  A recorded halt over one stays as a mismatch, closed by a match.
INSERT INTO "knomosis"."knomosis_reconciliation_result" ("deployment_id", "entity_type", "entity_ref", "outcome", "details", "low_watermark_seq") SELECT DISTINCT ON ("deployment_id", "entity_type", "entity_ref") "deployment_id", "entity_type", "entity_ref", 'match'::"knomosis"."knomosis_reconciliation_outcome", '{"kind": "event_gap_halt_retired"}'::jsonb, "low_watermark_seq" FROM "knomosis"."knomosis_reconciliation_result" WHERE "outcome" = 'halted_event_gap' ORDER BY "deployment_id", "entity_type", "entity_ref", "seq" DESC;--> statement-breakpoint
ALTER TYPE "knomosis"."knomosis_reconciliation_outcome" RENAME TO "knomosis_reconciliation_outcome_old";--> statement-breakpoint
CREATE TYPE "knomosis"."knomosis_reconciliation_outcome" AS ENUM('match', 'mismatch');--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_reconciliation_result" ALTER COLUMN "outcome" TYPE "knomosis"."knomosis_reconciliation_outcome" USING (CASE "outcome"::text WHEN 'halted_event_gap' THEN 'mismatch' ELSE "outcome"::text END)::"knomosis"."knomosis_reconciliation_outcome";--> statement-breakpoint
DROP TYPE "knomosis"."knomosis_reconciliation_outcome_old";
