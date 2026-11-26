-- "Part day" deduction: a worker paid by the day who only worked part of a day keeps
-- the day as worked and gets the unworked share deducted, shown on the payslip as
-- "Part day". Entered on the attendance page like cash advances / shop deductions.
--
-- Additive and safe to run more than once. Hand-written like 0022/0023, so it isn't in
-- meta/_journal.json; apply it to the database directly.

ALTER TYPE "public"."advance_type" ADD VALUE IF NOT EXISTS 'part_day';

ALTER TABLE "payroll_entries" ADD COLUMN IF NOT EXISTS "part_day_deductions" numeric(10, 2) NOT NULL DEFAULT '0';
