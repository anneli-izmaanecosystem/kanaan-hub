-- Day-paid workers: a bonus per day worked on top of the normal day rate, shown as its own
-- Bonus line on the payslip. Leave pays at the normal rate only; a run can switch the bonus
-- off for a quiet month. Applied to the database directly, as with the other recent migrations.
ALTER TABLE "workers" ADD COLUMN IF NOT EXISTS "day_bonus" numeric(10, 2);
ALTER TABLE "payroll_entries" ADD COLUMN IF NOT EXISTS "day_bonus_pay" numeric(10, 2) DEFAULT '0' NOT NULL;
ALTER TABLE "payroll_entries" ADD COLUMN IF NOT EXISTS "day_bonus_off" boolean DEFAULT false NOT NULL;
