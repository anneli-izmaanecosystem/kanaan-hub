-- Rand value of one paid annual-leave day, when it isn't the worker's current rate
-- (e.g. leave mostly earned before a pay increase). null = current rate.
-- Applied to the database directly, as with the other recent hand-applied migrations.
ALTER TABLE "workers" ADD COLUMN IF NOT EXISTS "leave_day_rate" numeric(10, 2);
