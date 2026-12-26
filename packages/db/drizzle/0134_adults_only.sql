-- Licio is for adults only (SPEC §19.4): a reader says so once, on first entry, and
-- no account carries an age.
--
-- 1. An account recorded as a teen, or with no recorded age, was not opened by a
--    declared adult.  Dropping the column would turn it into one, so it is suspended
--    first and stays closed until somebody looks at it.  The suspension is recorded as
--    a permanent system action: that record is what stops the expiry of an unrelated
--    temporary sanction from reopening the account, and what a steward reverts.  Its
--    prior state is the one from before every standing sanction, so that reverting it
--    after they have ended does not leave the account closed by nothing.
--
--    Its audit record is a keyed link in a chain, and the key belongs to the server, not
--    to this file.  "audit_pending" is what the server's moderation sweep clears in the
--    same transaction that appends the record; the sweep runs when the server starts.
ALTER TABLE "moderation_actions" ADD COLUMN "audit_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
INSERT INTO "moderation_actions" ("action", "target_type", "target_id", "subject_user_id", "reviewer_note", "audit_pending", "prior_state", "next_state")
SELECT 'suspend', 'account', "user_id", "user_id", 'Not recorded as an adult when Licio became adults-only (SPEC 19.4).', true,
  COALESCE(
    (SELECT COALESCE("standing"."prior_state", 'active') FROM "moderation_actions" AS "standing"
     WHERE "standing"."subject_user_id" = "users"."user_id" AND NOT "standing"."reverted"
       AND "standing"."action" IN ('restrict', 'suspend', 'ban')
     ORDER BY "standing"."created_at" LIMIT 1),
    CASE WHEN "account_state" = 'deactivated' THEN 'active' ELSE "account_state"::text END
  ), 'suspended'
FROM "users" WHERE "age_band_if_known" IS DISTINCT FROM 'adult' AND "account_state" <> 'deleted';--> statement-breakpoint
UPDATE "users" SET "account_state" = 'suspended' WHERE "age_band_if_known" IS DISTINCT FROM 'adult' AND "account_state" <> 'deleted';--> statement-breakpoint

-- 2. The age itself.
ALTER TABLE "users" DROP COLUMN "age_band_if_known";--> statement-breakpoint
DROP TYPE "public"."age_band_if_known";--> statement-breakpoint

-- 3. A stored PHI threshold override may still name the factor for minors, which the
--    validator now refuses; the rest of the override is kept.
UPDATE "pwatt_config" SET "value" = "value" - 'minorFactor' WHERE "config_key" = 'invariants.phiThresholds' AND jsonb_typeof("value") = 'object';--> statement-breakpoint

-- 4. A stored ranking profile may still name age groups, which the loader now refuses, and
--    one refused profile discards the operator's whole set.  A profile that served adults
--    keeps everything but the age groups; one that served only minors or readers of
--    unknown age is dropped, because letting it match adults would change their feed.  A
--    set left empty is removed, so the shipped profiles apply.
UPDATE "pwatt_config" SET "value" = jsonb_set("value", '{profiles}', COALESCE(
  (SELECT jsonb_agg("profile" #- '{selector,age_groups}' ORDER BY "position")
   FROM jsonb_array_elements("value" -> 'profiles') WITH ORDINALITY AS "stored" ("profile", "position")
   WHERE COALESCE("profile" #> '{selector,age_groups}', '[]') = '[]'
      OR "profile" #> '{selector,age_groups}' @> '["adult"]'),
  '[]'))
WHERE "config_key" = 'ranking.profiles' AND jsonb_typeof("value" -> 'profiles') = 'array'
  AND jsonb_path_exists("value", '$.profiles[*].selector.age_groups[*]');--> statement-breakpoint
DELETE FROM "pwatt_config" WHERE "config_key" = 'ranking.profiles' AND "value" -> 'profiles' = '[]';
