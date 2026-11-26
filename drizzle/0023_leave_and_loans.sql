-- Annual leave calculator + staff loans.
--
-- Additive only (new columns with defaults, new tables) and safe to run more than once.
-- Hand-written like 0022, so it isn't in meta/_journal.json; apply it to the database
-- directly, as with 0022.

-- Workers: how annual leave accrues
ALTER TABLE "workers" ADD COLUMN IF NOT EXISTS "leave_method" text;
ALTER TABLE "workers" ADD COLUMN IF NOT EXISTS "leave_start_date" date;
ALTER TABLE "workers" ADD COLUMN IF NOT EXISTS "hours_per_leave_day" numeric(4, 2) NOT NULL DEFAULT '8';

-- Payroll entries: paid leave + loan instalment
ALTER TABLE "payroll_entries" ADD COLUMN IF NOT EXISTS "leave_pay" numeric(10, 2) NOT NULL DEFAULT '0';
ALTER TABLE "payroll_entries" ADD COLUMN IF NOT EXISTS "loan_deduction" numeric(10, 2) NOT NULL DEFAULT '0';

CREATE TABLE IF NOT EXISTS "leave_ledger" (
  "id" serial PRIMARY KEY NOT NULL,
  "worker_id" integer NOT NULL,
  "run_id" integer,
  "month" date NOT NULL,
  "source" text,
  "hours_worked" numeric(7, 2),
  "earned" numeric(9, 4) NOT NULL DEFAULT '0',
  "taken" numeric(9, 4) NOT NULL DEFAULT '0',
  "unit" text NOT NULL,
  "status" text NOT NULL DEFAULT 'actual',
  "note" text,
  "created_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "leave_ledger_worker_run_unique" UNIQUE ("worker_id", "run_id")
);

CREATE TABLE IF NOT EXISTS "staff_loans" (
  "id" serial PRIMARY KEY NOT NULL,
  "worker_id" integer NOT NULL,
  "issued_date" date NOT NULL,
  "amount" numeric(10, 2) NOT NULL,
  "instalment" numeric(10, 2) NOT NULL,
  "first_deduction_date" date NOT NULL,
  "reason" text,
  "status" text NOT NULL DEFAULT 'active',
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "loan_repayments" (
  "id" serial PRIMARY KEY NOT NULL,
  "loan_id" integer NOT NULL,
  "run_id" integer,
  "date" date NOT NULL,
  "amount" numeric(10, 2) NOT NULL,
  "note" text,
  "created_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "loan_repayments_loan_run_unique" UNIQUE ("loan_id", "run_id")
);

-- Foreign keys, named the way drizzle-kit names them so schema diffs stay clean
DO $$ BEGIN
  ALTER TABLE "leave_ledger" ADD CONSTRAINT "leave_ledger_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "leave_ledger" ADD CONSTRAINT "leave_ledger_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "staff_loans" ADD CONSTRAINT "staff_loans_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_loan_id_staff_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."staff_loans"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "loan_repayments" ADD CONSTRAINT "loan_repayments_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
