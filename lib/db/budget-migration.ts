// The statements of drizzle/0027_budget_tracker.sql, for POST /api/migrate (Vercel's
// functions don't ship the drizzle folder, so the route can't read the file). Keep the
// two in step. Every statement is idempotent.
export const BUDGET_TRACKER_SQL: string[] = [
  `DO $$ BEGIN
  CREATE TYPE "budget_section" AS ENUM ('in', 'pay', 'fix', 'cap');
EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `CREATE TABLE IF NOT EXISTS "budget_plans" (
  "id" serial PRIMARY KEY NOT NULL,
  "key" text NOT NULL,
  "title" text NOT NULL,
  "source" text,
  "months" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "cash_months" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "opening" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "opening_note" text,
  "fx" numeric(10, 4),
  "capex_allocation" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "wealth_plan" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "budget_plans_key_unique" UNIQUE("key")
)`,
  `CREATE TABLE IF NOT EXISTS "budget_lines" (
  "id" serial PRIMARY KEY NOT NULL,
  "plan_id" integer NOT NULL,
  "key" text NOT NULL,
  "label" text NOT NULL,
  "section" "budget_section" NOT NULL,
  "sort" integer DEFAULT 0 NOT NULL,
  "budget" jsonb DEFAULT '{}'::jsonb NOT NULL,
  CONSTRAINT "budget_lines_plan_key_unique" UNIQUE("plan_id", "key"),
  CONSTRAINT "budget_lines_plan_id_budget_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."budget_plans"("id") ON DELETE cascade ON UPDATE no action
)`,
  `CREATE TABLE IF NOT EXISTS "budget_capex_items" (
  "id" serial PRIMARY KEY NOT NULL,
  "plan_id" integer NOT NULL,
  "key" text NOT NULL,
  "label" text NOT NULL,
  "category" text,
  "sort" integer DEFAULT 0 NOT NULL,
  "budget" jsonb DEFAULT '{}'::jsonb NOT NULL,
  CONSTRAINT "budget_capex_items_plan_key_unique" UNIQUE("plan_id", "key"),
  CONSTRAINT "budget_capex_items_plan_id_budget_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."budget_plans"("id") ON DELETE cascade ON UPDATE no action
)`,
  `CREATE TABLE IF NOT EXISTS "budget_actuals" (
  "id" serial PRIMARY KEY NOT NULL,
  "plan_id" integer NOT NULL,
  "month" text NOT NULL,
  "values" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "capex" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "bank_end" numeric(14, 2),
  "note" text,
  "status" text DEFAULT 'final' NOT NULL,
  "source" text,
  "updated_by" text,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "budget_actuals_plan_month_unique" UNIQUE("plan_id", "month"),
  CONSTRAINT "budget_actuals_plan_id_budget_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."budget_plans"("id") ON DELETE cascade ON UPDATE no action
)`,
  `CREATE TABLE IF NOT EXISTS "budget_mappings" (
  "id" serial PRIMARY KEY NOT NULL,
  "plan_id" integer NOT NULL,
  "source_system" text NOT NULL,
  "source_ref" text NOT NULL,
  "source_name" text,
  "target_kind" text NOT NULL,
  "target_key" text,
  "rule" text,
  "active" boolean DEFAULT true NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "budget_mappings_plan_source_unique" UNIQUE("plan_id", "source_system", "source_ref"),
  CONSTRAINT "budget_mappings_plan_id_budget_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."budget_plans"("id") ON DELETE cascade ON UPDATE no action
)`,
  `CREATE TABLE IF NOT EXISTS "cash_inputs" (
  "id" serial PRIMARY KEY NOT NULL,
  "plan_id" integer NOT NULL,
  "entry_date" date NOT NULL,
  "description" text NOT NULL,
  "direction" text NOT NULL,
  "amount" numeric(12, 2) NOT NULL,
  "target_kind" text NOT NULL,
  "target_key" text NOT NULL,
  "paid_by" text DEFAULT 'cash' NOT NULL,
  "notes" text,
  "created_by" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "cash_inputs_plan_id_budget_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."budget_plans"("id") ON DELETE cascade ON UPDATE no action
)`,
]

// drizzle/0028_qbo_connections.sql
export const QBO_CONNECTIONS_SQL: string[] = [
  `CREATE TABLE IF NOT EXISTS "qbo_connections" (
  "id" serial PRIMARY KEY NOT NULL,
  "realm_id" text NOT NULL,
  "company_name" text,
  "access_token" text NOT NULL,
  "refresh_token" text NOT NULL,
  "access_expires_at" timestamp NOT NULL,
  "refresh_expires_at" timestamp NOT NULL,
  "connected_by" text,
  "connected_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "qbo_connections_realm_id_unique" UNIQUE("realm_id")
)`,
]

// drizzle/0029_budget_report.sql
export const BUDGET_REPORT_SQL: string[] = [
  `ALTER TABLE "budget_actuals" ADD COLUMN IF NOT EXISTS "report" text`,
  `ALTER TABLE "budget_actuals" ADD COLUMN IF NOT EXISTS "report_at" timestamp`,
]
