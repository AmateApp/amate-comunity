CREATE TABLE "workspace_limits" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"storage_bytes" bigint NOT NULL,
	CONSTRAINT "workspace_storage_positive" CHECK ("workspace_limits"."storage_bytes" > 0)
);
--> statement-breakpoint
-- Preserve the old operator's overrides and historical accounting off the
-- active path. Clean installations have no historical rows to archive.
INSERT INTO workspace_limits SELECT workspace_id,storage_bytes FROM workspace_plans WHERE storage_bytes IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION workspace_storage_quota(w text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT storage_bytes FROM workspace_limits WHERE workspace_id=w),9223372036854775807::bigint)
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT FROM workspace_plans) OR EXISTS (SELECT FROM amber_steps) THEN
    CREATE TABLE IF NOT EXISTS legacy_commerce (kind text, record jsonb);
    INSERT INTO legacy_commerce SELECT 'assignment',to_jsonb(a) FROM workspace_plans a
      UNION ALL SELECT 'reservation',to_jsonb(a) FROM amber_steps a
      UNION ALL SELECT 'policy',to_jsonb(a) FROM support_policy a
      UNION ALL SELECT 'market',to_jsonb(a) FROM support_markets a;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='amate_app') THEN
      REVOKE ALL ON legacy_commerce FROM amate_app;
    END IF;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='amate_app') THEN
    REVOKE INSERT,UPDATE,DELETE ON workspace_limits FROM amate_app;
  END IF;
END $$;
--> statement-breakpoint
DROP TABLE amber_steps, workspace_plans, support_plans, support_markets, support_policy;
--> statement-breakpoint
ALTER TABLE "workspace_limits" ADD CONSTRAINT "workspace_limits_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;