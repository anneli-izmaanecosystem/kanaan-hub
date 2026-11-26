-- Editable day amounts on the attendance page. A day's amount can be typed over while
-- the run is open; the payroll engine still pays days × rate and adds the difference
-- (override − standard amount) as "day_adjustments", so gross, UIF and net follow.
--
-- Additive and safe to run more than once. Hand-written like 0022–0024, so it isn't in
-- meta/_journal.json; apply it to the database directly.

ALTER TABLE "attendance_days" ADD COLUMN IF NOT EXISTS "amount_override" numeric(10, 2);

ALTER TABLE "payroll_entries" ADD COLUMN IF NOT EXISTS "day_adjustments" numeric(10, 2) NOT NULL DEFAULT '0';
