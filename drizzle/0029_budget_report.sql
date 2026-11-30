-- The budget agent's monthly report, kept with the month (shown on the Budget page).
-- Idempotent; applied to the database directly and by POST /api/migrate.
ALTER TABLE "budget_actuals" ADD COLUMN IF NOT EXISTS "report" text;
ALTER TABLE "budget_actuals" ADD COLUMN IF NOT EXISTS "report_at" timestamp;
