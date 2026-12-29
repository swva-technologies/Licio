-- What Licio asks of its jurors (docs/planning/25-deals-and-juries.md, section 7):
-- the weekly practice cases, the reasons behind a vote, and what became of each
-- juror.  The ledger has the votes; none of this changes one.

-- 1. A side's one short reply to the other's file with who wrote it, the offer the
--    file came with, and whether the jurors picked that offer: the ledger forgets a
--    deal that is closed.
ALTER TABLE "knomosis"."deal_file"
	ADD COLUMN "reply" text,
	ADD COLUMN "reply_author_user_id" uuid REFERENCES "public"."users"("user_id") ON DELETE SET NULL,
	ADD COLUMN "offer" numeric(78, 0),
	ADD COLUMN "picked" boolean;--> statement-breakpoint

-- 2. The cases that jurors practise on: written ones, and disputes that are over.
CREATE TABLE "knomosis"."practice_case" (
	"case_id" uuid PRIMARY KEY NOT NULL,
	"proposal_id" uuid REFERENCES "knomosis"."governance_proposal"("proposal_id") ON DELETE CASCADE,
	"title" text NOT NULL,
	"agreed" text NOT NULL,
	"payer_says" text NOT NULL,
	"payee_says" text NOT NULL,
	"asset" text NOT NULL,
	"amount" numeric(78, 0) NOT NULL,
	"payer_offer" numeric(78, 0) NOT NULL,
	"payee_offer" numeric(78, 0) NOT NULL,
	"ruled" text,
	"answer" text,
	"withheld" boolean DEFAULT false NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"settled_at" timestamptz(3),
	CONSTRAINT "practice_case_ruled_check" CHECK ("ruled" IN ('payer', 'payee')),
	CONSTRAINT "practice_case_answer_check" CHECK ("answer" IN ('payer', 'payee', 'unclear')),
	CONSTRAINT "practice_case_settled_check" CHECK (("answer" IS NULL) = ("settled_at" IS NULL))
);--> statement-breakpoint
CREATE UNIQUE INDEX "practice_case_proposal_uq" ON "knomosis"."practice_case" ("proposal_id") WHERE "proposal_id" IS NOT NULL;--> statement-breakpoint

-- 3. Who was asked which, and what they said.  Without a week it was asked before
--    the person joined.  A written case can be asked again on a later duty day.
CREATE TABLE "knomosis"."practice_answer" (
	"user_id" uuid NOT NULL REFERENCES "public"."users"("user_id") ON DELETE CASCADE,
	"case_id" uuid NOT NULL REFERENCES "knomosis"."practice_case"("case_id") ON DELETE CASCADE,
	"week" integer,
	"asked_at" timestamptz(3) DEFAULT now() NOT NULL,
	"choice" text,
	"answered_at" timestamptz(3),
	CONSTRAINT "practice_answer_uq" UNIQUE NULLS NOT DISTINCT("user_id","case_id","week"),
	CONSTRAINT "practice_answer_choice_check" CHECK ("choice" IN ('payer', 'payee')),
	CONSTRAINT "practice_answer_answered_check" CHECK (("choice" IS NULL) = ("answered_at" IS NULL))
);--> statement-breakpoint
CREATE INDEX "practice_answer_case_idx" ON "knomosis"."practice_answer" ("case_id","answered_at");--> statement-breakpoint
CREATE INDEX "practice_answer_week_idx" ON "knomosis"."practice_answer" ("week") WHERE "week" IS NOT NULL;--> statement-breakpoint

-- 4. Why a juror voted as they did, for each choice they drafted a vote for.  `cast`
--    is the one that the ledger has.
CREATE TABLE "knomosis"."juror_opinion" (
	"proposal_id" uuid NOT NULL REFERENCES "knomosis"."governance_proposal"("proposal_id") ON DELETE CASCADE,
	"on_appeal" boolean NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "public"."users"("user_id") ON DELETE CASCADE,
	"choice" text NOT NULL,
	"reasons" text NOT NULL,
	"cast" boolean DEFAULT false NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "juror_opinion_pk" PRIMARY KEY("proposal_id","on_appeal","user_id","choice"),
	CONSTRAINT "juror_opinion_choice_check" CHECK ("choice" IN ('payer', 'payee'))
);--> statement-breakpoint
CREATE INDEX "juror_opinion_user_idx" ON "knomosis"."juror_opinion" ("user_id");--> statement-breakpoint

-- 5. Who was drawn for which dispute, also if they never voted: nobody practises on
--    a case of their own.
CREATE TABLE "knomosis"."juror_draw" (
	"proposal_id" uuid NOT NULL REFERENCES "knomosis"."governance_proposal"("proposal_id") ON DELETE CASCADE,
	"user_id" uuid NOT NULL REFERENCES "public"."users"("user_id") ON DELETE CASCADE,
	CONSTRAINT "juror_draw_pk" PRIMARY KEY("proposal_id","user_id")
);--> statement-breakpoint
CREATE INDEX "juror_draw_user_idx" ON "knomosis"."juror_draw" ("user_id");--> statement-breakpoint

-- 6. What became of each juror, one line after the other.  Rows are only added, so
--    a decision is its own record; two that are written at once collide on `seq`.
CREATE TABLE "knomosis"."juror_event" (
	"user_id" uuid NOT NULL REFERENCES "public"."users"("user_id") ON DELETE CASCADE,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"week" integer,
	"note" text,
	"by_user_id" uuid REFERENCES "public"."users"("user_id") ON DELETE SET NULL,
	"at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "juror_event_pk" PRIMARY KEY("user_id","seq"),
	CONSTRAINT "juror_event_kind_check" CHECK ("kind" IN ('passed', 'done', 'missed', 'absent', 'points', 'bribery', 'review', 'cleared', 'upheld')),
	CONSTRAINT "juror_event_week_check" CHECK (("week" IS NOT NULL) = ("kind" IN ('done', 'missed')))
);--> statement-breakpoint
CREATE UNIQUE INDEX "juror_event_week_uq" ON "knomosis"."juror_event" ("user_id","week") WHERE "week" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "juror_event_at_idx" ON "knomosis"."juror_event" ("at");
