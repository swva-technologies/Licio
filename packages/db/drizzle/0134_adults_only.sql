-- Licio is for adults only (SPEC §19.4): a reader says so once, on first entry, and
-- no account carries an age.
--
-- 1. An account recorded as a teen, or with no recorded age, was not opened by a
--    declared adult.  Dropping the column would turn it into one, so it is suspended
--    first and stays closed until somebody looks at it.
UPDATE "users" SET "account_state" = 'suspended' WHERE "age_band_if_known" IS DISTINCT FROM 'adult' AND "account_state" <> 'deleted';--> statement-breakpoint

-- 2. The age itself.
ALTER TABLE "users" DROP COLUMN "age_band_if_known";--> statement-breakpoint
DROP TYPE "public"."age_band_if_known";--> statement-breakpoint

-- 3. A stored PHI threshold override may still name the factor for minors, which the
--    validator now refuses; the rest of the override is kept.
UPDATE "pwatt_config" SET "value" = "value" - 'minorFactor' WHERE "config_key" = 'invariants.phiThresholds' AND jsonb_typeof("value") = 'object';
