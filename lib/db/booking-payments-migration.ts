// The statements of drizzle/0030_booking_payments.sql, for POST /api/migrate (Vercel's
// functions don't ship the drizzle folder). Keep the two in step. Every statement is
// idempotent.
export const BOOKING_PAYMENTS_SQL: string[] = [
  `CREATE TABLE IF NOT EXISTS "booking_payments" (
  "id" serial PRIMARY KEY NOT NULL,
  "booking_id" integer NOT NULL,
  "amount" numeric(10, 2) NOT NULL,
  "paid_on" date NOT NULL,
  "method" text,
  "note" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "booking_payments_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action
)`,
  `CREATE INDEX IF NOT EXISTS "booking_payments_booking_id_idx" ON "booking_payments" ("booking_id")`,
  `INSERT INTO "booking_payments" ("booking_id", "amount", "paid_on", "method", "note")
SELECT b."id", b."deposit_paid", COALESCE(b."pay_date", b."check_in"), b."payment_method",
       CASE WHEN b."pay_date" IS NULL THEN 'Brought over from the old single deposit; no pay date was recorded' END
FROM "bookings" b
WHERE b."deposit_paid" > 0
  AND NOT EXISTS (SELECT 1 FROM "booking_payments" p WHERE p."booking_id" = b."id")`,
]
