-- QuickBooks Online connection for the budget agent's read-only QBO tools (/api/mcp).
-- Idempotent; applied to the database directly and by POST /api/migrate.
CREATE TABLE IF NOT EXISTS "qbo_connections" (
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
);
