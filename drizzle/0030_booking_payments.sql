-- Several payments per booking, each with its own amount, date and method.
-- Idempotent; applied to the database directly and by POST /api/migrate
-- (lib/db/booking-payments-migration.ts holds the same statements).
CREATE TABLE IF NOT EXISTS "booking_payments" (
  "id" serial PRIMARY KEY NOT NULL,
  "booking_id" integer NOT NULL,
  "amount" numeric(10, 2) NOT NULL,
  "paid_on" date NOT NULL,
  "method" text,
  "note" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "booking_payments_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action
);
CREATE INDEX IF NOT EXISTS "booking_payments_booking_id_idx" ON "booking_payments" ("booking_id");
-- Backfill: a booking with money already recorded gets that amount as its first payment,
-- dated on its pay date (or its check-in when none was entered). Bookings that already
-- have payment rows are left alone, so re-running changes nothing.
INSERT INTO "booking_payments" ("booking_id", "amount", "paid_on", "method", "note")
SELECT b."id", b."deposit_paid", COALESCE(b."pay_date", b."check_in"), b."payment_method",
       CASE WHEN b."pay_date" IS NULL THEN 'Brought over from the old single deposit; no pay date was recorded' END
FROM "bookings" b
WHERE b."deposit_paid" > 0
  AND NOT EXISTS (SELECT 1 FROM "booking_payments" p WHERE p."booking_id" = b."id");
