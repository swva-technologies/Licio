-- A room's treasury is an account of the Knomosis ledger, not an address, and
-- what a wallet signs for it is the ledger's own action (LI.2).

-- 1. The treasury is named by its room's number on the ledger.  There is no
--    mapping from an address to a room, so a row that exists stops the
--    migration here (a NOT NULL column without a default).
ALTER TABLE "knomosis"."room_treasury" ADD COLUMN "ledger_room" bigint NOT NULL;--> statement-breakpoint
ALTER TABLE "knomosis"."room_treasury" DROP COLUMN "treasury_address";--> statement-breakpoint
ALTER TABLE "knomosis"."room_treasury" ADD CONSTRAINT "room_treasury_ledger_room_check" CHECK ("ledger_room" >= 0);--> statement-breakpoint
CREATE UNIQUE INDEX "room_treasury_ledger_room_uq" ON "knomosis"."room_treasury" ("deployment_id","ledger_room");--> statement-breakpoint

-- 2. One live action per signer and nonce, and the lookup a ledger event uses.
CREATE UNIQUE INDEX "knomosis_action_ledger_nonce_uq" ON "knomosis"."knomosis_action_record" ("deployment_id",("signed_action" #>> '{ledger,message,signer}'),("signed_action" #>> '{ledger,message,nonce}')) WHERE "submission_state" NOT IN ('failed', 'reverted');--> statement-breakpoint

-- 3. A ledger event of a type Licio does not track is not an error, so nothing
--    halts on one: the state that said so goes from both enums.  An action it
--    stopped is reconciled again.  A recorded halt stays on record as a
--    mismatch, closed by a match: the ingest cursor stands before the event, so
--    it is read again, and an open mismatch would bar the treasuries for ever.
ALTER TYPE "knomosis"."knomosis_reconciliation_state" RENAME TO "knomosis_reconciliation_state_old";--> statement-breakpoint
CREATE TYPE "knomosis"."knomosis_reconciliation_state" AS ENUM('pending', 'matched', 'mismatch');--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_action_record" ALTER COLUMN "reconciliation_state" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_action_record" ALTER COLUMN "reconciliation_state" TYPE "knomosis"."knomosis_reconciliation_state" USING (CASE "reconciliation_state"::text WHEN 'halted_unsupported_version' THEN 'pending' ELSE "reconciliation_state"::text END)::"knomosis"."knomosis_reconciliation_state";--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_action_record" ALTER COLUMN "reconciliation_state" SET DEFAULT 'pending';--> statement-breakpoint
DROP TYPE "knomosis"."knomosis_reconciliation_state_old";--> statement-breakpoint
INSERT INTO "knomosis"."knomosis_reconciliation_result" ("deployment_id", "entity_type", "entity_ref", "outcome", "details", "low_watermark_seq") SELECT DISTINCT ON ("deployment_id", "entity_type", "entity_ref") "deployment_id", "entity_type", "entity_ref", 'match'::"knomosis"."knomosis_reconciliation_outcome", '{"kind": "unsupported_version_halt_retired"}'::jsonb, "low_watermark_seq" FROM "knomosis"."knomosis_reconciliation_result" WHERE "outcome" = 'halted_unsupported_version' ORDER BY "deployment_id", "entity_type", "entity_ref", "seq" DESC;--> statement-breakpoint
ALTER TYPE "knomosis"."knomosis_reconciliation_outcome" RENAME TO "knomosis_reconciliation_outcome_old";--> statement-breakpoint
CREATE TYPE "knomosis"."knomosis_reconciliation_outcome" AS ENUM('match', 'mismatch', 'halted_event_gap');--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_reconciliation_result" ALTER COLUMN "outcome" TYPE "knomosis"."knomosis_reconciliation_outcome" USING (CASE "outcome"::text WHEN 'halted_unsupported_version' THEN 'mismatch' ELSE "outcome"::text END)::"knomosis"."knomosis_reconciliation_outcome";--> statement-breakpoint
DROP TYPE "knomosis"."knomosis_reconciliation_outcome_old";--> statement-breakpoint

-- 4. Every governance signature now passes the eligibility and weight gate, so
--    each has a weight.  A row without one came from the generic submit path and
--    was never counted.
DELETE FROM "knomosis"."governance_signature" WHERE "weight_snapshot" IS NULL;--> statement-breakpoint
ALTER TABLE "knomosis"."governance_signature" ALTER COLUMN "weight_snapshot" SET NOT NULL;
