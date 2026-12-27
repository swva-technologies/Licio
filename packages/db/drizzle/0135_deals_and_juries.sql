-- Grants that are held until they are delivered, and the juries that settle a
-- dispute about one (docs/planning/25-deals-and-juries.md).  The ledger holds the
-- deal, the offers and the ballots; what is here is what only Licio knows.

-- 1. The steps of a deal that a wallet signs.
ALTER TYPE "knomosis"."knomosis_action_type" RENAME TO "knomosis_action_type_old";--> statement-breakpoint
CREATE TYPE "knomosis"."knomosis_action_type" AS ENUM('treasury_deposit', 'bounty_contribution', 'room_open', 'payout_proposal', 'charter_proposal', 'officers_proposal', 'proposal_vote', 'proposal_cancel', 'grant_payout', 'charter_update', 'steward_rotation', 'deal_proposal', 'deal_opening', 'deal_accept', 'deal_offer', 'deal_ballot', 'deal_appeal', 'deal_close');--> statement-breakpoint
ALTER TABLE "knomosis"."knomosis_action_record" ALTER COLUMN "action_type" TYPE "knomosis"."knomosis_action_type" USING "action_type"::text::"knomosis"."knomosis_action_type";--> statement-breakpoint
DROP TYPE "knomosis"."knomosis_action_type_old";--> statement-breakpoint

-- 2. What closing a held grant paid.  The ledger forgets a deal that is closed.
ALTER TABLE "knomosis"."governance_proposal" ADD COLUMN "ledger_result" jsonb, ADD COLUMN "ledger_result_at" timestamptz(3);--> statement-breakpoint

-- 3. What each side writes for the jurors.  Its offer on the ledger names the
--    hash, so a file is fixed from then on; until then the versions before it stay.
CREATE TABLE "knomosis"."deal_file" (
	"proposal_id" uuid NOT NULL REFERENCES "knomosis"."governance_proposal"("proposal_id") ON DELETE CASCADE,
	"side" text NOT NULL,
	"author_user_id" uuid REFERENCES "public"."users"("user_id") ON DELETE SET NULL,
	"body" text NOT NULL,
	"file_hash" text NOT NULL,
	"summary" text,
	"filed" boolean DEFAULT false NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "deal_file_pk" PRIMARY KEY("proposal_id","side","file_hash"),
	CONSTRAINT "deal_file_side_check" CHECK ("side" IN ('payer', 'payee'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "deal_file_filed_uq" ON "knomosis"."deal_file" ("proposal_id","side") WHERE "filed";--> statement-breakpoint

-- 4. The people Licio's registrar puts in the pool of jurors and takes out of it.
CREATE TABLE "knomosis"."juror" (
	"juror_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"deployment_id" uuid NOT NULL,
	"user_id" uuid REFERENCES "public"."users"("user_id") ON DELETE SET NULL,
	"wallet_account_id" uuid REFERENCES "wallet"."wallet_accounts"("wallet_account_id") ON DELETE SET NULL,
	"actor_id" text NOT NULL,
	"wanted" boolean NOT NULL,
	"place" text,
	"told_of" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "juror_actor_uq" ON "knomosis"."juror" ("deployment_id","actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "juror_user_uq" ON "knomosis"."juror" ("deployment_id","user_id") WHERE "wanted";
