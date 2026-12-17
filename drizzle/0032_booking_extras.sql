-- Extra charges on bookings: food and drinks, day trips and transfers, each with its own payment.
-- Idempotent; applied to the database directly and by POST /api/migrate
-- (lib/db/booking-extras-migration.ts holds the same statements). Existing booking columns are not changed.
DO $$ BEGIN
  CREATE TYPE "public"."booking_extra_type" AS ENUM('food_drinks', 'day_trip', 'transfer');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS "booking_extras" (
  "id" serial PRIMARY KEY NOT NULL,
  "booking_id" integer NOT NULL,
  "type" "booking_extra_type" NOT NULL,
  "description" text NOT NULL,
  "charge_date" date NOT NULL,
  "amount" numeric(10, 2) NOT NULL,
  "vendor_name" text,
  "vendor_vat_registered" boolean,
  "sto_received" numeric(10, 2),
  "paid_amount" numeric(10, 2) DEFAULT '0' NOT NULL,
  "paid_on" date,
  "paid_method" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "booking_extras_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action
);
CREATE INDEX IF NOT EXISTS "booking_extras_booking_id_idx" ON "booking_extras" ("booking_id");
CREATE INDEX IF NOT EXISTS "booking_extras_charge_date_idx" ON "booking_extras" ("charge_date");
