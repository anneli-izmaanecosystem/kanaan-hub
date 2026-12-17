// The statements of drizzle/0031_compliance_calendar.sql, for POST /api/migrate (Vercel's
// functions don't ship the drizzle folder). Keep the two in step. Every statement is
// idempotent: the seed only runs while the table is still empty.
//
// Seed dates were checked against SARS and CIPC on 16 Dec 2026. A date nobody has
// published yet, or that depends on a registration date not on file, is left blank.
export const COMPLIANCE_SQL: string[] = [
  `DO $$ BEGIN
  CREATE TYPE "public"."compliance_status" AS ENUM('open', 'submitted', 'paid');
EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `DO $$ BEGIN
  CREATE TYPE "public"."compliance_recurrence" AS ENUM('none', 'monthly', 'bimonthly', 'yearly');
EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `CREATE TABLE IF NOT EXISTS "compliance_items" (
  "id" serial PRIMARY KEY NOT NULL,
  "entity" text NOT NULL,
  "obligation" text NOT NULL,
  "period" text,
  "due_date" date,
  "status" "compliance_status" DEFAULT 'open' NOT NULL,
  "handled_by" text,
  "notes" text,
  "recurrence" "compliance_recurrence" DEFAULT 'none' NOT NULL,
  "next_date_known" boolean DEFAULT true NOT NULL,
  "due_day" integer,
  "next_item_id" integer,
  "completed_on" date,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS "compliance_items_due_date_idx" ON "compliance_items" ("due_date")`,
  `INSERT INTO "compliance_items" ("entity", "obligation", "period", "due_date", "handled_by", "recurrence", "next_date_known", "notes", "due_day")
SELECT *, CASE
  WHEN "due_date" IS NULL THEN NULL
  WHEN "obligation" LIKE 'EMP201%' OR "obligation" LIKE 'UIF%' THEN 7
  ELSE 31 END FROM (VALUES
  ('Maroi Boerdery BK', 'EMP201 (PAYE, UIF, SDL)', 'Dec 2026', DATE '2027-01-07', 'Proforum', 'monthly'::compliance_recurrence, true,
   'SARS: due the 7th of the next month, or the last business day before it when the 7th is a weekend or public holiday. Add a row like this for any other entity that runs payroll.'),
  ('Izmaan Property Developments', 'UIF declaration (uFiling)', 'Dec 2026', DATE '2027-01-07', NULL, 'monthly'::compliance_recurrence, true,
   'Due the 7th of the next month, as in your reminders.'),
  ('Simba Ventures (Kanaan Guest Farm)', 'VAT201 return and payment', 'Period ending Nov 2026', DATE '2026-12-31', NULL, 'none'::compliance_recurrence, true,
   'SARS eFiling: last business day of the month after the period ends. Not set to repeat: 31 Dec and 26 Feb fit a bi-monthly Category A vendor, but 31 May does not, so please confirm the VAT category on eFiling.'),
  ('AK Nel Legacy Trust', 'ITR12T income tax return', '2026 tax year (Mar 2025 to Feb 2026)', DATE '2027-01-22', NULL, 'yearly'::compliance_recurrence, false,
   'SARS: final ITR12T deadline for the 2026 filing season. SARS announces the date each year, so next year''s item starts without a date.'),
  ('Simba Ventures (Kanaan Guest Farm)', 'VAT201 return', 'Period ending Jan 2027', DATE '2027-02-26', NULL, 'none'::compliance_recurrence, true,
   'SARS eFiling: last business day of February (28 Feb 2027 is a Sunday).'),
  ('Simba Ventures (Kanaan Guest Farm)', 'Second provisional tax (IRP6)', '2027 year of assessment (Mar 2026 to Feb 2027)', DATE '2027-02-26', NULL, 'yearly'::compliance_recurrence, true,
   'SARS: last business day of the year of assessment. 28 Feb 2027 is a Sunday, so Friday 26 Feb. February year-end confirmed in QuickBooks.'),
  ('Maroi Boerdery BK', 'Second provisional tax (IRP6)', '2027 year of assessment', DATE '2027-02-26', NULL, 'yearly'::compliance_recurrence, true,
   'SARS: last business day of the year of assessment. Assumes a February year-end, as in your reminders.'),
  ('Maroi Vidyayatan Technologies', 'Second provisional tax (IRP6)', '2027 year of assessment', DATE '2027-02-26', NULL, 'yearly'::compliance_recurrence, true,
   'SARS: last business day of the year of assessment. Assumes a February year-end. Dormant, being deregistered.'),
  ('Anneli (personal)', 'Second provisional tax (IRP6)', '2027 year of assessment (Mar 2026 to Feb 2027)', DATE '2027-02-26', NULL, 'yearly'::compliance_recurrence, true,
   'SARS: last business day of February. 28 Feb 2027 is a Sunday.'),
  ('Simba Ventures (Kanaan Guest Farm)', 'ITR14 company income tax return', 'Year ended Feb 2026', DATE '2027-02-26', NULL, 'yearly'::compliance_recurrence, true,
   'SARS: 12 months after year-end. 28 Feb 2027 is a Sunday, so filed by Friday 26 Feb to be safe.'),
  ('Maroi Boerdery BK', 'ITR14 income tax return', 'Year ended Feb 2026', DATE '2027-02-26', NULL, 'yearly'::compliance_recurrence, true,
   'SARS: 12 months after year-end. Assumes a February year-end.'),
  ('Maroi Vidyayatan Technologies', 'ITR14 income tax return', 'Year ended Feb 2026', DATE '2027-02-26', NULL, 'yearly'::compliance_recurrence, true,
   'SARS: 12 months after year-end. Assumes a February year-end. Dormant, being deregistered.'),
  ('Maroi Boerdery BK', 'EMP501 annual reconciliation', 'Mar 2026 to Feb 2027', NULL::date, 'Proforum', 'yearly'::compliance_recurrence, false,
   'Filing window is usually April to May. Fill in the date when SARS publishes it.'),
  ('Maroi Boerdery BK', 'COIDA return of earnings', 'Mar 2026 to Feb 2027', NULL::date, NULL, 'yearly'::compliance_recurrence, false,
   'Compensation Fund, usually April to May. Fill in the date when it is published. Add a row for any other entity with employees.'),
  ('Simba Ventures (Kanaan Guest Farm)', 'VAT201 return and payment', 'Period ending Apr 2027', DATE '2027-05-31', NULL, 'none'::compliance_recurrence, true,
   'SARS eFiling: last business day of May. See the note on the December VAT item about the VAT category.'),
  ('Simba Ventures (Kanaan Guest Farm)', 'CIPC annual return', '2027', NULL::date, NULL, 'yearly'::compliance_recurrence, true,
   'CIPC: within 30 business days after the anniversary of registration. Fill in the date from CIPC; it then repeats each year.'),
  ('Maroi Boerdery BK', 'CIPC annual return', '2027', NULL::date, NULL, 'yearly'::compliance_recurrence, true,
   'A close corporation files in its anniversary month. Fill in the date from CIPC; it then repeats each year.'),
  ('Izmaan Property Developments', 'CIPC annual return', '2027', NULL::date, NULL, 'yearly'::compliance_recurrence, true,
   'CIPC: within 30 business days after the anniversary of registration. Fill in the date from CIPC.'),
  ('Labour Link Software', 'CIPC annual return', '2027', NULL::date, NULL, 'yearly'::compliance_recurrence, true,
   'This year''s return is done. Fill in next year''s date from CIPC.'),
  ('Maroi Vidyayatan Technologies', 'CIPC annual return', '2027', NULL::date, NULL, 'yearly'::compliance_recurrence, true,
   'Dormant, being deregistered. CIPC expects annual returns to be up to date for a voluntary deregistration; confirm with CIPC.')
) AS seed("entity", "obligation", "period", "due_date", "handled_by", "recurrence", "next_date_known", "notes")
WHERE NOT EXISTS (SELECT 1 FROM "compliance_items")`,
]
