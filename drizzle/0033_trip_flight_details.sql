-- Flight details and notes on Dispatch trips: what the owner needs to know to collect a
-- guest from a flight, kept on the trip itself and shown on the board. All nullable.
-- Idempotent; applied by POST /api/migrate (lib/db/trip-details-migration.ts holds the
-- same statements). Run it BEFORE redeploying the WhatsApp service, which reads these columns.
ALTER TABLE "trips" ADD COLUMN IF NOT EXISTS "flight_number" text;
ALTER TABLE "trips" ADD COLUMN IF NOT EXISTS "flight_arrives_at" timestamp;
ALTER TABLE "trips" ADD COLUMN IF NOT EXISTS "notes" text;
