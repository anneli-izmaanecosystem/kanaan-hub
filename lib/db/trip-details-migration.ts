// The statements of drizzle/0033_trip_flight_details.sql, for POST /api/migrate (Vercel's
// functions don't ship the drizzle folder). Keep the two in step. Every statement is
// idempotent. Run it before redeploying the WhatsApp service, which reads these columns.
export const TRIP_DETAILS_SQL: string[] = [
  `ALTER TABLE "trips" ADD COLUMN IF NOT EXISTS "flight_number" text`,
  `ALTER TABLE "trips" ADD COLUMN IF NOT EXISTS "flight_arrives_at" timestamp`,
  `ALTER TABLE "trips" ADD COLUMN IF NOT EXISTS "notes" text`,
]
