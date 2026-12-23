CREATE TABLE "workspace_plans" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"plan_id" text DEFAULT 'community' NOT NULL,
	"seat_limit" integer,
	"storage_bytes" bigint,
	CONSTRAINT "workspace_plan_limits" CHECK ("workspace_plans"."seat_limit" >= 1 and "workspace_plans"."storage_bytes" > 0)
);
--> statement-breakpoint
-- Keep existing provider records for the operator to reconcile offline. Empty
-- installations never create this archive. No credentials or invoices are sent.
DO $$
BEGIN
  IF EXISTS (SELECT FROM support_billing) OR EXISTS (SELECT FROM support_closures)
      OR EXISTS (SELECT FROM ai_usage WHERE customer IS NOT NULL OR reported_at IS NOT NULL) THEN
    CREATE TABLE legacy_commerce AS
      SELECT 'assignment'::text AS kind, to_jsonb(b) AS record FROM support_billing b
      UNION ALL SELECT 'closure', to_jsonb(c) FROM support_closures c
      UNION ALL SELECT 'usage', jsonb_build_object('id',id, 'customer',customer, 'report_after',report_after, 'reported_at',reported_at)
        FROM ai_usage WHERE customer IS NOT NULL OR reported_at IS NOT NULL
      UNION ALL SELECT 'catalog', to_jsonb(p) FROM support_plans p;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'amate_app') THEN
      REVOKE ALL ON legacy_commerce FROM amate_app;
    END IF;
  END IF;
END $$;
--> statement-breakpoint
-- Retain larger installation-specific limits. Do not turn old seat prices or
-- inactive quotes into an Enterprise entitlement.
INSERT INTO workspace_plans (workspace_id, plan_id, seat_limit, storage_bytes)
SELECT b.workspace_id,
  CASE WHEN b.status IN ('active', 'trialing') AND
    (b.plan_id = 'custom' OR (b.plan_id = b.quote_plan_id AND b.plan_id NOT IN ('free','pro','team')))
    THEN 'enterprise' ELSE 'community' END,
  CASE WHEN p.included_seats + b.extra_seats > 10000 THEN p.included_seats + b.extra_seats END,
  CASE WHEN p.storage_bytes > 107374182400 THEN p.storage_bytes END
FROM support_billing b JOIN support_plans p ON p.id = b.plan_id;
--> statement-breakpoint
ALTER TABLE ai_usage DROP COLUMN customer, DROP COLUMN report_after, DROP COLUMN reported_at;
--> statement-breakpoint
DROP TABLE support_billing;
--> statement-breakpoint
DROP TABLE support_closures;
--> statement-breakpoint
INSERT INTO support_plans (id, monthly_cents, included_seats, seat_cents, storage_bytes, monthly_budget_micros, mcp)
SELECT edition, 0, greatest(10000, included_seats), 0, greatest(107374182400, storage_bytes), 0, true
FROM support_plans CROSS JOIN (VALUES ('community'), ('enterprise')) AS editions(edition)
WHERE id = 'free'
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint
DELETE FROM support_plans WHERE id NOT IN ('community','enterprise');
--> statement-breakpoint
ALTER TABLE "support_plans" DROP CONSTRAINT "support_plan_limits";--> statement-breakpoint
ALTER TABLE "companion_profiles" ADD COLUMN "setup" jsonb;--> statement-breakpoint
ALTER TABLE "workspace_plans" ADD CONSTRAINT "workspace_plans_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_plans" ADD CONSTRAINT "workspace_plans_plan_id_support_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."support_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_plans" DROP COLUMN "monthly_cents";--> statement-breakpoint
ALTER TABLE "support_plans" DROP COLUMN "seat_cents";--> statement-breakpoint
ALTER TABLE "support_plans" DROP COLUMN "monthly_budget_micros";--> statement-breakpoint
ALTER TABLE "support_plans" DROP COLUMN "mcp";--> statement-breakpoint
ALTER TABLE "support_plans" ADD CONSTRAINT "support_plan_editions" CHECK ("support_plans"."id" in ('community','enterprise'));--> statement-breakpoint
ALTER TABLE "support_plans" ADD CONSTRAINT "support_plan_limits" CHECK ("support_plans"."included_seats" >= 1 and "support_plans"."storage_bytes" > 0);
--> statement-breakpoint
-- Both trigger paths use exactly the same quota and continue to account for
-- unpurged objects, skills, revisions and the recount guard.
CREATE FUNCTION workspace_storage_quota(w text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(a.storage_bytes, p.storage_bytes)
  FROM support_plans p LEFT JOIN workspace_plans a ON a.workspace_id = w
  WHERE p.id = coalesce(a.plan_id, 'community')
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION support_document_storage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delta bigint := 0; total bigint; quota bigint; w text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    delta := -OLD.asset_bytes;
    IF OLD.purged_at IS NULL THEN
      delta := delta - octet_length(OLD.title) - octet_length(OLD.search_text);
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    delta := delta + NEW.asset_bytes;
    IF NEW.purged_at IS NULL THEN
      delta := delta + octet_length(NEW.title) + octet_length(NEW.search_text);
    END IF;
  END IF;
  w := CASE WHEN TG_OP = 'DELETE' THEN OLD.workspace_id ELSE NEW.workspace_id END;
  IF delta = 0 OR NOT EXISTS (SELECT 1 FROM workspaces WHERE id = w) THEN RETURN NULL; END IF;
  INSERT INTO support_storage(workspace_id, used_bytes) VALUES (w, delta)
    ON CONFLICT (workspace_id) DO UPDATE SET used_bytes = support_storage.used_bytes + EXCLUDED.used_bytes RETURNING used_bytes INTO total;
  IF delta > 0 AND current_setting('amate.recount_storage', true) IS DISTINCT FROM 'on' THEN
    quota := workspace_storage_quota(w);
    IF quota IS NULL THEN RAISE EXCEPTION 'Missing workspace plan'; END IF;
    IF total > quota THEN RAISE EXCEPTION 'Storage limit reached' USING ERRCODE='P4001'; END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION skill_storage_delta(w text, delta bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE total bigint; quota bigint;
BEGIN
  IF delta = 0 OR NOT EXISTS (SELECT FROM workspaces WHERE id=w) THEN RETURN; END IF;
  INSERT INTO support_storage(workspace_id,used_bytes) VALUES (w,delta)
    ON CONFLICT(workspace_id) DO UPDATE SET used_bytes=support_storage.used_bytes+EXCLUDED.used_bytes RETURNING used_bytes INTO total;
  IF delta > 0 THEN
    quota := workspace_storage_quota(w);
    IF quota IS NULL THEN RAISE EXCEPTION 'Missing workspace plan'; END IF;
    IF total > quota THEN RAISE EXCEPTION 'Storage limit reached' USING ERRCODE='P4001'; END IF;
  END IF;
END $$;

--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'amate_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON support_plans, workspace_plans FROM amate_app;
  END IF;
END $$;
