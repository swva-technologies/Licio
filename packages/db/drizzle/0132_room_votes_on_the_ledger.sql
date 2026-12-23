-- A room with real money votes on the Knomosis ledger and nowhere else (GL.7,
-- docs/planning/24-room-votes-on-the-ledger.md).

-- 1. What Licio counted by itself goes: ballots with their weights, delegated
--    units, delegations, the reservations of a passed proposal, the grants with
--    their milestones, the agent's own spends, and the nonces of the signatures
--    nobody but Licio read.
DROP TABLE "knomosis"."governance_delegated_unit_claim";--> statement-breakpoint
DROP TABLE "knomosis"."governance_signature";--> statement-breakpoint
DROP TABLE "knomosis"."delegation_record";--> statement-breakpoint
DROP TABLE "knomosis"."treasury_reservation";--> statement-breakpoint
DROP TABLE "knomosis"."treasury_grant";--> statement-breakpoint
DROP TABLE "knomosis"."agent_treasury_action";--> statement-breakpoint
DROP TABLE "knomosis"."knomosis_action_nonce";--> statement-breakpoint
DROP TYPE "knomosis"."delegation_state";--> statement-breakpoint
DROP TYPE "knomosis"."treasury_reservation_state";--> statement-breakpoint
DROP TYPE "knomosis"."grant_milestone_state";--> statement-breakpoint
DROP TYPE "knomosis"."grant_review_state";--> statement-breakpoint
DROP TYPE "knomosis"."grant_payout_state";--> statement-breakpoint

-- 2. A proposal of a real-asset room names its number and its effect on the
--    ledger.  One that was opened before has neither, was never on a ledger, and
--    cannot be put there, so it goes with its challenges.
DELETE FROM "knomosis"."governance_proposal" WHERE NOT "simulation_mode";--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" DROP COLUMN "category";--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" DROP COLUMN "voting_ends_at";--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" DROP COLUMN "challenge_window_ends_at";--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" DROP COLUMN "eligible_basis_count";--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" DROP COLUMN "eligible_basis_at";--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" DROP COLUMN "tally_snapshot";--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" ADD COLUMN "ledger_number" numeric(20, 0);--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" ADD COLUMN "ledger_effect" jsonb;--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" ADD CONSTRAINT "governance_proposal_ledger_check" CHECK ("simulation_mode" OR ("ledger_number" IS NOT NULL AND "ledger_effect" IS NOT NULL));--> statement-breakpoint
CREATE UNIQUE INDEX "governance_proposal_ledger_number_uq" ON "knomosis"."governance_proposal" ("room_id","ledger_number");--> statement-breakpoint
DROP INDEX "knomosis"."governance_proposal_recovery_idx";--> statement-breakpoint
ALTER TYPE "knomosis"."proposal_voting_state" RENAME TO "proposal_voting_state_old";--> statement-breakpoint
CREATE TYPE "knomosis"."proposal_voting_state" AS ENUM('open', 'passed', 'rejected', 'deliberation');--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" ALTER COLUMN "voting_state" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" ALTER COLUMN "voting_state" TYPE "knomosis"."proposal_voting_state" USING "voting_state"::text::"knomosis"."proposal_voting_state";--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" ALTER COLUMN "voting_state" SET DEFAULT 'open';--> statement-breakpoint
DROP TYPE "knomosis"."proposal_voting_state_old";--> statement-breakpoint
ALTER TYPE "knomosis"."proposal_execution_state" RENAME TO "proposal_execution_state_old";--> statement-breakpoint
CREATE TYPE "knomosis"."proposal_execution_state" AS ENUM('not_executed', 'timelocked', 'executing', 'executed', 'blocked');--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" ALTER COLUMN "execution_state" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" ALTER COLUMN "execution_state" TYPE "knomosis"."proposal_execution_state" USING "execution_state"::text::"knomosis"."proposal_execution_state";--> statement-breakpoint
ALTER TABLE "knomosis"."governance_proposal" ALTER COLUMN "execution_state" SET DEFAULT 'not_executed';--> statement-breakpoint
DROP TYPE "knomosis"."proposal_execution_state_old";--> statement-breakpoint
CREATE INDEX "governance_proposal_recovery_idx" ON "knomosis"."governance_proposal" ("execution_state","execution_claimed_at");--> statement-breakpoint

-- 3. A payout is a proposal now, so an intent only ever pays in.  A payout
--    intent that exists stops the migration here: its money may have moved.
DROP INDEX "knomosis"."payment_intent_room_idem_uq";--> statement-breakpoint
DROP INDEX "knomosis"."payment_intent_treasury_idx";--> statement-breakpoint
ALTER TYPE "knomosis"."payment_target_type" RENAME TO "payment_target_type_old";--> statement-breakpoint
CREATE TYPE "knomosis"."payment_target_type" AS ENUM('treasury_deposit', 'bounty_contribution');--> statement-breakpoint
ALTER TABLE "knomosis"."payment_intent" ALTER COLUMN "target_type" TYPE "knomosis"."payment_target_type" USING "target_type"::text::"knomosis"."payment_target_type";--> statement-breakpoint
DROP TYPE "knomosis"."payment_target_type_old";--> statement-breakpoint
CREATE INDEX "payment_intent_treasury_idx" ON "knomosis"."payment_intent" ("treasury_id","target_type");--> statement-breakpoint

-- 4. The voters Licio's registrar puts on a room's list and takes off it.
CREATE TABLE "knomosis"."room_voter" (
	"voter_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"user_id" uuid REFERENCES "public"."users"("user_id") ON DELETE SET NULL,
	"wallet_account_id" uuid REFERENCES "wallet"."wallet_accounts"("wallet_account_id") ON DELETE SET NULL,
	"actor_id" text NOT NULL,
	"wanted" boolean NOT NULL,
	"member" boolean DEFAULT false NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "room_voter_actor_uq" ON "knomosis"."room_voter" ("room_id","actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "room_voter_user_uq" ON "knomosis"."room_voter" ("room_id","user_id") WHERE "wanted";--> statement-breakpoint

-- 5. What a wallet signs is an action of the ledger, one kind for each thing a
--    member does in their room.  `proposal_sign` was Licio's own and none was
--    ever sent.
ALTER TYPE "knomosis"."knomosis_action_type" RENAME TO "knomosis_action_type_old";--> statement-breakpoint
CREATE TYPE "knomosis"."knomosis_action_type" AS ENUM('treasury_deposit', 'bounty_contribution', 'room_open', 'payout_proposal', 'charter_proposal', 'officers_proposal', 'proposal_vote', 'proposal_cancel', 'grant_payout', 'charter_update', 'steward_rotation');--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_action_record" ALTER COLUMN "action_type" TYPE "knomosis"."knomosis_action_type" USING "action_type"::text::"knomosis"."knomosis_action_type";--> statement-breakpoint
DROP TYPE "knomosis"."knomosis_action_type_old";
